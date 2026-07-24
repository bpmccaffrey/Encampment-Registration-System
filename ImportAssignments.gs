// Bulk CSV import into Assignments — a batch counterpart to the single-row
// saveAssignment() in Assignments.gs. Menu-triggered (like Sync RZ Export),
// not part of the worker-facing AssignmentsPage.html flow. No Drive Advanced
// Service needed — unlike the RZ .xlsx sync, a .csv is parsed directly with
// Utilities.parseCsv, no Drive upload/conversion round-trip required.

const ASSIGNMENTS_IMPORT_LOG_SHEET = 'AssignmentImportLog';

// CAPID is the match key; Flight/Building/Room are the fields actually written
// to Assignments. The source CSV's own LastUpdated/SourceTab columns are never
// written into Assignments.LastUpdated/UpdatedBy — those two always reflect the
// import itself (import time + the email of whoever ran the import), same
// automatic-attribution convention as every other write in this app (see
// getActiveUserEmail_() in Code.gs). LastUpdated/SourceTab from the file are
// preserved instead in AssignmentImportLog for audit purposes.
const ASSIGNMENTS_CSV_REQUIRED_COLUMNS = ['CAPID', 'Flight', 'Building', 'Room'];

function showImportAssignmentsDialog() {
  var html = HtmlService.createHtmlOutputFromFile('ImportAssignmentsDialog')
    .setWidth(500)
    .setHeight(400);
  SpreadsheetApp.getUi().showModalDialog(html, 'Import Assignments CSV');
}

// Main import function (called from client via google.script.run).
// Returns a plain object with no Date values — see the Date-object gotcha in CLAUDE.md.
function processAssignmentsImport(filename, csvText) {
  var warnings = [];
  var added = 0, updated = 0, skipped = 0;

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server busy — please try again in a moment.' };
  }

  try {
    var rows = Utilities.parseCsv(csvText);
    if (!rows.length) {
      return { success: false, error: 'The file is empty.' };
    }

    var headers = rows[0].map(function(h) { return String(h).trim(); });
    var colMap  = {};
    headers.forEach(function(h, i) { if (h) colMap[h] = i; });

    var missing = ASSIGNMENTS_CSV_REQUIRED_COLUMNS.filter(function(c) { return !(c in colMap); });
    if (missing.length) {
      return { success: false, error: 'Missing required column(s): ' + missing.join(', ') + '.' };
    }

    var dataRows = rows.slice(1).filter(function(row) {
      return row.some(function(v) { return String(v).trim() !== ''; });
    });

    var ss          = SpreadsheetApp.getActiveSpreadsheet();
    var workerEmail = getActiveUserEmail_();
    var now         = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');

    // Registrations lookup — catches a mistyped or unregistered CAPID. An assignment
    // for a nonexistent person is silently useless, so warn instead of writing an
    // orphan row (same existence check saveAssignment() already does per-row).
    var knownCapids = {};
    var regSheet    = ss.getSheetByName(REG_SHEET);
    if (regSheet && regSheet.getLastRow() > 1) {
      var regData   = regSheet.getDataRange().getValues();
      var regColMap = buildColMap_(regData[0]);
      for (var r = 1; r < regData.length; r++) {
        var id = String(regData[r][regColMap[CAPID_COL]] || '').trim();
        if (id) knownCapids[id] = true;
      }
    }

    var assignSheet = getOrCreateSheet_(ss, ASSIGNMENTS_SHEET,
      ['CAPID', 'Flight', 'Building', 'Room', 'Identifier', 'LastUpdated', 'UpdatedBy']);
    var existingData = assignSheet.getDataRange().getValues();
    var aColMap       = buildColMap_(existingData[0]);

    var existingByCapid = {};
    for (var r = 1; r < existingData.length; r++) {
      var id = String(existingData[r][aColMap['CAPID']] || '').trim();
      if (id) existingByCapid[id] = r;
    }

    var finalData    = existingData.map(function(row) { return row.slice(); });
    var logRows      = [];
    var seenInFile    = {};

    dataRows.forEach(function(csvRow) {
      var capid    = String(csvRow[colMap['CAPID']]    || '').trim();
      var flight   = String(csvRow[colMap['Flight']]   || '').trim();
      var building = String(csvRow[colMap['Building']] || '').trim();
      var room     = String(csvRow[colMap['Room']]     || '').trim();
      var sourceTab       = ('SourceTab' in colMap)    ? String(csvRow[colMap['SourceTab']]    || '').trim() : '';
      var csvLastUpdated  = ('LastUpdated' in colMap)  ? String(csvRow[colMap['LastUpdated']]  || '').trim() : '';

      if (!capid) {
        warnings.push('Row skipped — blank CAPID.');
        skipped++;
        return;
      }

      if (seenInFile[capid]) {
        warnings.push('CAPID ' + capid + ': appears more than once in the file — later row wins.');
      }
      seenInFile[capid] = true;

      if (!knownCapids[capid]) {
        warnings.push('CAPID ' + capid + ': not found in Registrations — skipped.');
        skipped++;
        logRows.push([now, capid, flight, building, room, sourceTab, csvLastUpdated, 'Skipped - unknown CAPID', workerEmail, filename]);
        return;
      }

      // Written by column name, not fixed position — the sheet may carry columns
      // this import doesn't manage (e.g. Identifier, set only from AssignmentsPage.html).
      // A CSV-driven update must never blank out those out-of-band values.
      if (capid in existingByCapid) {
        var idx         = existingByCapid[capid];
        var existingRow = finalData[idx];
        var changed = String(existingRow[aColMap['Flight']]   || '') !== flight
                   || String(existingRow[aColMap['Building']] || '') !== building
                   || String(existingRow[aColMap['Room']]     || '') !== room;
        if (changed) {
          var updatedRow = existingRow.slice(); // preserve columns this import doesn't manage
          updatedRow[aColMap['Flight']]     = flight;
          updatedRow[aColMap['Building']]   = building;
          updatedRow[aColMap['Room']]       = room;
          updatedRow[aColMap['LastUpdated']] = now;
          updatedRow[aColMap['UpdatedBy']]   = workerEmail;
          finalData[idx] = updatedRow;
          updated++;
          logRows.push([now, capid, flight, building, room, sourceTab, csvLastUpdated, 'Updated', workerEmail, filename]);
        } else {
          skipped++;
          logRows.push([now, capid, flight, building, room, sourceTab, csvLastUpdated, 'Skipped - unchanged', workerEmail, filename]);
        }
      } else {
        var newRow = new Array(existingData[0].length).fill('');
        newRow[aColMap['CAPID']]       = capid;
        newRow[aColMap['Flight']]      = flight;
        newRow[aColMap['Building']]    = building;
        newRow[aColMap['Room']]        = room;
        newRow[aColMap['LastUpdated']] = now;
        newRow[aColMap['UpdatedBy']]   = workerEmail;
        finalData.push(newRow);
        existingByCapid[capid] = finalData.length - 1; // guard against duplicate CAPIDs within the same file
        added++;
        logRows.push([now, capid, flight, building, room, sourceTab, csvLastUpdated, 'Added', workerEmail, filename]);
      }
    });

    assignSheet.clearContents();
    assignSheet.getRange(1, 1, finalData.length, existingData[0].length).setValues(finalData);
    assignSheet.setFrozenRows(1);

    appendAssignmentImportLog_(ss, logRows);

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
    lock.releaseLock();
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function appendAssignmentImportLog_(ss, logRows) {
  if (!logRows.length) return;
  var sheet = ss.getSheetByName(ASSIGNMENTS_IMPORT_LOG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(ASSIGNMENTS_IMPORT_LOG_SHEET);
    sheet.appendRow(['Timestamp', 'CAPID', 'Flight', 'Building', 'Room', 'SourceTab', 'CSVLastUpdated', 'Action', 'ImportedBy', 'SourceFile']);
    sheet.setFrozenRows(1);
  }
  sheet.getRange(sheet.getLastRow() + 1, 1, logRows.length, logRows[0].length).setValues(logRows);
}
