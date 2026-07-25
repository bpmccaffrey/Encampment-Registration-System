// All shared constants (REG_SHEET, CAPID_COL, STATUSLOG_SHEET) and helpers
// (buildColMap_, getOrCreateSheet_, getRegistrantByCapid_) are declared in
// SyncRZ.gs and CheckIn.gs and available in this shared scope.

const VALID_STATUSES = ['Present', 'Pending', 'Away', 'O-Flight', 'Departed', 'Cancelled'];

// ── Page-load data ────────────────────────────────────────────────────────────
//
// Returns every registrant (all five attendee types) with their current status
// joined in from StatusLog, plus the live cadet:senior ratio. No Date objects.

function getRosterPageData() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) {
      return { roster: [], ratio: null, error: 'Registrations sheet not found — run an RZ sync first.' };
    }
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);

    var statusMap = buildStatusMap_(ss);
    var ratio     = computeRatio_(statusMap, regData, regColMap);

    // Assignments join — read-only here; Flight and Identifier are only ever
    // edited on the Assignments screen (Assignments.gs), this just surfaces
    // the current values.
    var identifierByCAPID = {};
    var flightByCAPID     = {};
    var assignSheet = ss.getSheetByName('Assignments');
    if (assignSheet && assignSheet.getLastRow() > 1) {
      var aData   = assignSheet.getDataRange().getValues();
      var aColMap = buildColMap_(aData[0]);
      for (var r = 1; r < aData.length; r++) {
        var id = String(aData[r][aColMap['CAPID']] || '').trim();
        if (!id) continue;
        identifierByCAPID[id] = String(aData[r][aColMap['Identifier']] || '');
        flightByCAPID[id]     = String(aData[r][aColMap['Flight']]     || '');
      }
    }

    var roster = [];
    for (var r = 1; r < regData.length; r++) {
      var row          = regData[r];
      var capid        = String(row[regColMap[CAPID_COL]]        || '').trim();
      var attendeeType = String(row[regColMap['AttendeeType']]   || '').trim();
      if (!capid || !attendeeType) continue;

      var s = statusMap[capid] || { status: 'Pending', lastChange: '', lastChangedBy: '' };
      roster.push({
        capid:         capid,
        nameLast:      String(row[regColMap['NameLast']]  || ''),
        nameFirst:     String(row[regColMap['NameFirst']] || ''),
        unit:          String(row[regColMap['Unit']]      || ''),
        attendeeType:  attendeeType,
        currentStatus: s.status,
        lastChange:    s.lastChange,
        lastChangedBy: s.lastChangedBy,
        identifier:    identifierByCAPID[capid] || '',
        flight:        flightByCAPID[capid]     || ''
      });
    }

    return { roster: roster, ratio: ratio };

  } catch (e) {
    return { roster: [], ratio: null, error: e.message };
  }
}

// ── Lightweight ratio refresh ─────────────────────────────────────────────────
//
// Called every 30 s client-side to keep the ratio current across stations
// without reloading the full roster.

function getRatioStats() {
  try {
    var ss        = SpreadsheetApp.getActiveSpreadsheet();
    var statusMap = buildStatusMap_(ss);
    var regSheet  = ss.getSheetByName(REG_SHEET);
    if (!regSheet) return { cadetsPresent: 0, seniorsPresent: 0, ratio: null, ok: true };
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);
    return computeRatio_(statusMap, regData, regColMap);
  } catch (e) {
    return { error: e.message };
  }
}

// ── Roster export (.xlsx) ─────────────────────────────────────────────────────
//
// Exports whatever rows the client currently has filtered/visible on the page
// (type tab, status filter, flight filter, search) — the client sends the
// exact row set, already formatted for display, so this just lays it into a
// throwaway Sheet and converts it. Apps Script has no native xlsx writer, so
// the standard approach is: build a temporary spreadsheet, ask Google's own
// export endpoint to convert it, then delete the temp file.

function exportRosterXlsx(rows) {
  var tempSs = null;
  try {
    if (!rows || !rows.length) {
      return { success: false, error: 'No rows to export — adjust filters first.' };
    }

    var headers = ['Last Name', 'First Name', 'CAPID', 'Unit', 'Flight', 'Identifier',
      'Type', 'Status', 'Changed', 'By'];
    var data = [headers];
    rows.forEach(function(p) {
      data.push([
        p.nameLast || '', p.nameFirst || '', p.capid || '', p.unit || '',
        p.flight || '', p.identifier || '', p.typeLabel || '', p.currentStatus || '',
        p.lastChange || '', p.lastChangedBy || ''
      ]);
    });

    tempSs = SpreadsheetApp.create('RosterExport_' + new Date().getTime());
    var sheet = tempSs.getSheets()[0];
    sheet.getRange(1, 1, data.length, headers.length).setValues(data);
    SpreadsheetApp.flush();

    var fileId = tempSs.getId();
    var url    = 'https://docs.google.com/spreadsheets/d/' + fileId + '/export?format=xlsx';
    var token  = ScriptApp.getOAuthToken();
    var resp   = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    });

    if (resp.getResponseCode() !== 200) {
      throw new Error('Export conversion failed (HTTP ' + resp.getResponseCode() + ').');
    }

    var base64   = Utilities.base64Encode(resp.getBlob().getBytes());
    var filename = 'StatusRoster_' +
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmm') + '.xlsx';

    return { success: true, base64: base64, filename: filename };

  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    if (tempSs) { try { DriveApp.getFileById(tempSs.getId()).setTrashed(true); } catch (_) {} }
  }
}

// ── Status change ─────────────────────────────────────────────────────────────
//
// Acquires a script lock, reads current status inside the lock, skips if already
// in the target state (idempotency for double-taps), otherwise appends a new
// StatusLog row. Returns a plain object with no Date objects.

function changeStatus(capid, newStatus) {
  capid     = String(capid     || '').trim();
  newStatus = String(newStatus || '').trim();
  var workerName = getActiveUserEmail_();

  if (!capid) {
    return { success: false, error: 'CAPID is required.' };
  }
  if (VALID_STATUSES.indexOf(newStatus) === -1) {
    return { success: false, error: 'Invalid status: ' + newStatus };
  }

  var ss  = SpreadsheetApp.getActiveSpreadsheet();
  var reg = getRegistrantByCapid_(ss, capid);
  if (!reg) {
    return { success: false, error: 'CAPID ' + capid + ' not found in Registrations.' };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server is busy — please try again in a moment.' };
  }

  try {
    var slSheet = getOrCreateSheet_(ss, STATUSLOG_SHEET,
      ['Timestamp', 'CAPID', 'AttendeeType', 'OldStatus', 'NewStatus', 'ChangedBy']);

    var oldStatus = getCurrentStatus_(slSheet, capid);

    // Don't write a duplicate row if submitted twice for the same transition.
    if (oldStatus === newStatus) {
      return { success: true, alreadyInState: true, status: newStatus };
    }

    var now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    slSheet.appendRow([now, capid, reg.attendeeType, oldStatus, newStatus, workerName]);

    return {
      success:       true,
      alreadyInState: false,
      oldStatus:     oldStatus,
      newStatus:     newStatus,
      timestamp:     now,
      changedBy:     workerName
    };

  } finally {
    lock.releaseLock();
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

// Scans StatusLog once and returns CAPID → { status, lastChange (HH:mm), lastChangedBy, lastChangeRaw }.
// StatusLog is append-only in chronological order, so scanning forward and
// overwriting the map entry on each match gives the most-recent row for each CAPID.
// lastChangeRaw holds the unformatted cell value (Date or string) for callers
// that need to compute elapsed time — see parseLogTimestamp_. Never send it to
// the client as-is; a raw Date silently nulls the entire google.script.run response.
function buildStatusMap_(ss) {
  var map     = {};
  var slSheet = ss.getSheetByName(STATUSLOG_SHEET);
  if (!slSheet || slSheet.getLastRow() <= 1) return map;

  var data   = slSheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);

  for (var r = 1; r < data.length; r++) {
    var capid = String(data[r][colMap['CAPID']] || '').trim();
    if (!capid) continue;
    var ts = data[r][colMap['Timestamp']];
    map[capid] = {
      status:        String(data[r][colMap['NewStatus']]  || ''),
      lastChange:    ts instanceof Date
                       ? Utilities.formatDate(ts, Session.getScriptTimeZone(), 'HH:mm')
                       : String(ts || '').slice(11, 16),
      lastChangedBy: String(data[r][colMap['ChangedBy']] || ''),
      lastChangeRaw: ts
    };
  }
  return map;
}

// Converts a StatusLog Timestamp cell (Date, if Sheets auto-recognized it, or the
// original 'yyyy-MM-dd HH:mm:ss' string otherwise) into a real Date, correctly
// anchored to the script's timezone either way. Returns null if unparseable —
// callers should skip elapsed-time calculations rather than guess.
function parseLogTimestamp_(ts) {
  if (ts instanceof Date) return ts;
  var s = String(ts || '').trim();
  if (!s) return null;
  try {
    return Utilities.parseDate(s, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  } catch (e) {
    return null;
  }
}

// Returns the current status for a CAPID by scanning StatusLog (called inside
// the change lock so the read is consistent with the write).
function getCurrentStatus_(sheet, capid) {
  if (sheet.getLastRow() <= 1) return 'Pending';
  var data   = sheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);
  var current = 'Pending';
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][colMap['CAPID']] || '').trim() === capid) {
      current = String(data[r][colMap['NewStatus']] || '') || 'Pending';
    }
  }
  return current;
}

// Computes the live cadet:senior ratio from the status map and Registrations data.
// Only Present status counts on either side. Visitors are excluded (never in Registrations).
function computeRatio_(statusMap, regData, regColMap) {
  var cadetsPresent = 0, seniorsPresent = 0;

  for (var r = 1; r < regData.length; r++) {
    var capid = String(regData[r][regColMap[CAPID_COL]]      || '').trim();
    var type  = String(regData[r][regColMap['AttendeeType']] || '').trim();
    if (!capid || !type) continue;

    var status = (statusMap[capid] && statusMap[capid].status) || 'Pending';
    if (status !== 'Present') continue;

    if (CADET_TYPES.indexOf(type) !== -1) cadetsPresent++;
    else if (type === 'SENIOR_MEMBER') seniorsPresent++;
  }

  var ratio, ok;
  if (seniorsPresent === 0) {
    ratio = null;
    ok    = cadetsPresent === 0;
  } else {
    ratio = Math.round((cadetsPresent / seniorsPresent) * 10) / 10;
    ok    = ratio <= 12;
  }

  return { cadetsPresent: cadetsPresent, seniorsPresent: seniorsPresent, ratio: ratio, ok: ok };
}
