// Requires Drive Advanced Service: Apps Script editor → Services → Drive API v3

const REG_SHEET      = 'Registrations';
const SYNC_LOG_SHEET = 'Sync Log';
const BACKUP_PREFIX  = 'Backup_';
const MAX_BACKUPS    = 10;
const CAPID_COL      = 'RegistrantsCAPID';

// Canonical column order for the Registrations sheet.
// All RZ columns are carried through by header name; three project-added columns trail.
const REG_COLUMNS = [
  'RegistrantsCAPID', 'Rank', 'NameLast', 'NameFirst', 'NameMiddle',
  'Unit', 'Gender', 'MbrType', 'SubEvents', 'StaffMember',
  'RegistrationStatus', 'Email', 'CellPhonePrimary', 'HomePhonePrimary',
  'EmergencyContactName', 'EmergencyContactNumber',
  'MeetsAttendPrereqs', 'RequirementsByPassed',
  'IS100', 'IS700', 'FirstAid', 'AGH', 'MonthlySafety', 'ICUTDate',
  'WingRunner', 'ORMB', 'ORMI', 'CPPTExpiration', 'IntroCAP',
  'Date116', 'Date117_1/2/3',
  'AttendeeType', 'SourceFile', 'LastSyncedDate'
];

// SubEvents is the authoritative source for attendee type — do not infer from MbrType.
const SUBEVENT_TO_TYPE = {
  'Basic Student':                     'STUDENT_CADET',
  'Advanced Encampment - ES Focus':    'ES_CADET',
  'Advanced Encampment - STEM Focus':  'STEM_CADET',
  'Cadet Cadre Only':                  'CADET_CADRE',
  'Senior Members Only':               'SENIOR_MEMBER'
};

// STUDENT_CADET, ES_CADET, and STEM_CADET are separately totaled (distinct RZ
// sub-events) but behave identically everywhere else: check-in eligibility,
// O-Flight status eligibility, and the ratio/room-separation "cadet" grouping.
// Use these shared lists instead of re-deriving the set in each file.
const STUDENT_CADET_TYPES = ['STUDENT_CADET', 'ES_CADET', 'STEM_CADET'];
const CADET_TYPES          = STUDENT_CADET_TYPES.concat(['CADET_CADRE']);

// ── Entry point ─────────────────────────────────────────────────────────────

function showSyncDialog() {
  var html = HtmlService.createHtmlOutputFromFile('SyncRZDialog')
    .setWidth(500)
    .setHeight(360);
  SpreadsheetApp.getUi().showModalDialog(html, 'Sync RZ Export');
}

// ── Main sync function (called from client via google.script.run) ────────────
//
// Returns a plain object with no Date values — a single unconverted Date in the
// return payload silently nulls the entire response on the client side.

function processRZUpload(filename, base64Data) {
  var warnings = [];
  var added = 0, updated = 0, skipped = 0;
  var tempFileId = null, convertedId = null;

  try {
    // ── 1. Decode the xlsx blob, upload to Drive, convert to Sheets format ──
    var blob = Utilities.newBlob(
      Utilities.base64Decode(base64Data),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename
    );
    tempFileId = DriveApp.createFile(blob).getId();

    var converted = Drive.Files.copy(
      { name: '_enc_sync_tmp_' + Date.now(), mimeType: 'application/vnd.google-apps.spreadsheet' },
      tempFileId
    );
    convertedId = converted.id;

    var rzAllValues = SpreadsheetApp.openById(convertedId).getSheets()[0]
      .getDataRange().getValues();

    // ── 2. Locate the header row by scanning for the CAPID column ───────────
    var headerRowIdx = -1;
    for (var i = 0; i < Math.min(rzAllValues.length, 10); i++) {
      if (rzAllValues[i].map(String).indexOf(CAPID_COL) !== -1) {
        headerRowIdx = i;
        break;
      }
    }
    if (headerRowIdx === -1) {
      return { success: false, error: 'Column "' + CAPID_COL + '" not found in the first 10 rows of the uploaded file.' };
    }

    var rzHeaders = rzAllValues[headerRowIdx].map(function(h) { return String(h).trim(); });
    var rzColMap  = {};
    rzHeaders.forEach(function(h, i) { if (h) rzColMap[h] = i; });

    if (!('SubEvents' in rzColMap)) {
      return { success: false, error: 'Column "SubEvents" not found — cannot determine AttendeeType.' };
    }

    var rzDataRows = rzAllValues.slice(headerRowIdx + 1).filter(function(row) {
      return String(row[rzColMap[CAPID_COL]] || '').trim() !== '';
    });

    // ── 3. Load the Registrations sheet ─────────────────────────────────────
    var ss       = SpreadsheetApp.getActiveSpreadsheet();
    var regSheet = getOrCreateRegistrationsSheet_(ss);

    var existingData = regSheet.getDataRange().getValues();
    // If the sheet exists but is entirely blank, initialize it.
    if (existingData.length === 1 && existingData[0].every(function(v) { return v === ''; })) {
      existingData = [REG_COLUMNS.slice()];
    }

    var regHeaders    = existingData[0].map(function(h) { return String(h).trim(); });
    var capidColIdx   = regHeaders.indexOf(CAPID_COL);
    var subEventsIdx  = regHeaders.indexOf('SubEvents');

    // CAPID → index in existingData (0-based, row 0 = header)
    var existingByCAPID = {};
    for (var r = 1; r < existingData.length; r++) {
      var id = String(existingData[r][capidColIdx] || '').trim();
      if (id) existingByCAPID[id] = r;
    }

    // ── 4. Snapshot Registrations before any writes ──────────────────────────
    createBackup_(ss, existingData);

    // ── 5. Build the final row set ───────────────────────────────────────────
    var now      = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var finalData = existingData.map(function(row) { return row.slice(); });

    rzDataRows.forEach(function(rzRow) {
      var capid = String(rzRow[rzColMap[CAPID_COL]] || '').trim();
      if (!capid) return;

      var subEvents    = String(rzRow[rzColMap['SubEvents']] || '').trim();
      var attendeeType = SUBEVENT_TO_TYPE[subEvents];
      if (!attendeeType) {
        warnings.push('CAPID ' + capid + ': unrecognized SubEvents value "' + subEvents + '" — skipped, needs manual review.');
        skipped++;
        return;
      }

      // Build the new row aligned to regHeaders column order.
      // Date cells are converted to strings here to prevent the Apps Script
      // silent-null bug that nulls the entire return payload on a raw Date.
      var newRegRow = regHeaders.map(function(col) {
        if (col === 'AttendeeType')   return attendeeType;
        if (col === 'SourceFile')     return filename;
        if (col === 'LastSyncedDate') return now;
        if (col === 'Unit')           return buildUnitField_(rzRow, rzColMap);
        var rzIdx = rzColMap[col];
        if (rzIdx === undefined) return '';
        var val = rzRow[rzIdx];
        if (val instanceof Date) return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        return (val === null || val === undefined) ? '' : String(val);
      });

      if (capid in existingByCAPID) {
        var existingRowIdx = existingByCAPID[capid];
        var existingRow    = finalData[existingRowIdx];

        // Warn if SubEvents changed — a type change between syncs needs a human look.
        if (subEventsIdx !== -1) {
          var oldSubEvents = String(existingRow[subEventsIdx]).trim();
          if (oldSubEvents && oldSubEvents !== subEvents) {
            var oldType = SUBEVENT_TO_TYPE[oldSubEvents] || 'UNKNOWN';
            warnings.push('CAPID ' + capid + ': SubEvents changed from "' + oldSubEvents +
              '" to "' + subEvents + '"' +
              (oldType !== attendeeType ? ' (type change: ' + oldType + ' → ' + attendeeType + ')' : '') + '.');
          }
        }

        // Compare data columns; SourceFile and LastSyncedDate always update and
        // don't count as a content change.
        var dataChanged = regHeaders.some(function(col, i) {
          if (col === 'SourceFile' || col === 'LastSyncedDate') return false;
          var oldVal = (existingRow[i] === null || existingRow[i] === undefined) ? '' : String(existingRow[i]);
          return String(newRegRow[i]) !== oldVal;
        });

        finalData[existingRowIdx] = newRegRow;
        if (dataChanged) { updated++; } else { skipped++; }

      } else {
        finalData.push(newRegRow);
        existingByCAPID[capid] = finalData.length - 1; // guard against duplicate CAPIDs within the same file
        added++;
      }
    });

    // ── 6. Write the final row set in one batch ──────────────────────────────
    regSheet.clearContents();
    regSheet.getRange(1, 1, finalData.length, regHeaders.length).setValues(finalData);
    regSheet.setFrozenRows(1);

    // ── 7. Append to Sync Log and prune old backups ──────────────────────────
    appendSyncLog_(ss, {
      timestamp: now,
      filename:  filename,
      added:     added,
      updated:   updated,
      skipped:   skipped,
      total:     rzDataRows.length,
      warnings:  warnings.length
    });
    pruneBackups_(ss);

    return {
      success: true,
      added:    added,
      updated:  updated,
      skipped:  skipped,
      total:    added + updated + skipped,
      warnings: warnings
    };

  } catch (e) {
    return { success: false, error: e.message };

  } finally {
    // Always clean up the temporary Drive files, even on error.
    if (tempFileId) { try { DriveApp.getFileById(tempFileId).setTrashed(true); } catch (_) {} }
    if (convertedId) { try { DriveApp.getFileById(convertedId).setTrashed(true); } catch (_) {} }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Registrations.Unit is Region-Wing-Unit concatenated with dashes (e.g. "NER-MA-002"),
// built from three separate RZ columns. The Unit number is zero-padded to 3 digits
// defensively in case the Drive xlsx→Sheets conversion reads it as a number and drops
// leading zeros.
function buildUnitField_(rzRow, rzColMap) {
  var region = String(rzRow[rzColMap['Region']] || '').trim();
  var wing   = String(rzRow[rzColMap['Wing']] || '').trim();
  var unit   = String(rzRow[rzColMap['Unit']] || '').trim();
  if (/^\d+$/.test(unit)) unit = ('000' + unit).slice(-3);
  return [region, wing, unit].filter(function(s) { return s; }).join('-');
}

function getOrCreateRegistrationsSheet_(ss) {
  var sheet = ss.getSheetByName(REG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(REG_SHEET);
    sheet.appendRow(REG_COLUMNS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function createBackup_(ss, data) {
  if (data.length <= 1) return; // Header-only or empty sheet — nothing worth snapshotting.
  var ts          = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmm');
  var backupSheet = ss.insertSheet(BACKUP_PREFIX + ts);
  backupSheet.getRange(1, 1, data.length, data[0].length).setValues(data);
}

function pruneBackups_(ss) {
  var backups = ss.getSheets()
    .filter(function(s) { return s.getName().indexOf(BACKUP_PREFIX) === 0; })
    .sort(function(a, b) { return a.getName() < b.getName() ? -1 : 1; });
  while (backups.length > MAX_BACKUPS) {
    ss.deleteSheet(backups.shift());
  }
}

function appendSyncLog_(ss, entry) {
  var logSheet = ss.getSheetByName(SYNC_LOG_SHEET);
  if (!logSheet) {
    logSheet = ss.insertSheet(SYNC_LOG_SHEET);
    logSheet.appendRow(['Timestamp', 'SourceFile', 'Added', 'Updated', 'Skipped', 'Total', 'Warnings']);
    logSheet.setFrozenRows(1);
  }
  logSheet.appendRow([
    entry.timestamp, entry.filename,
    entry.added, entry.updated, entry.skipped, entry.total, entry.warnings
  ]);
}
