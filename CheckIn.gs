// REG_SHEET and CAPID_COL are declared in SyncRZ.gs and shared across this project.

const CHECKINS_SHEET  = 'DayOf_CheckIns';
const STATUSLOG_SHEET = 'StatusLog';

// ── Page-load data ────────────────────────────────────────────────────────────
//
// Called once per session. Returns every student-cadet-type registrant
// (STUDENT_CADET, ES_CADET, STEM_CADET — see STUDENT_CADET_TYPES in SyncRZ.gs)
// from Registrations with their Assignments joined in, plus a CAPID→timestamp
// map of already-checked-in cadets so the client can display status without
// an extra round-trip.
// No Date objects in the return value — a single raw Date silently nulls everything.

function getCheckInPageData() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) {
      return { cadets: [], checkedInCAPIDs: {},
               error: 'Registrations sheet not found — run an RZ sync first.' };
    }
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);

    // Assignments may not exist yet if no assignments have been entered.
    var assignByCAPID = {};
    var assignSheet = ss.getSheetByName('Assignments');
    if (assignSheet && assignSheet.getLastRow() > 1) {
      var aData   = assignSheet.getDataRange().getValues();
      var aColMap = buildColMap_(aData[0]);
      for (var r = 1; r < aData.length; r++) {
        var id = String(aData[r][aColMap['CAPID']] || '').trim();
        if (id) {
          assignByCAPID[id] = {
            flight:     String(aData[r][aColMap['Flight']]     || ''),
            building:   String(aData[r][aColMap['Building']]   || ''),
            room:       String(aData[r][aColMap['Room']]       || ''),
            identifier: String(aData[r][aColMap['Identifier']] || '')
          };
        }
      }
    }

    // DayOf_CheckIns may not exist yet on the morning of the event.
    var checkedInCAPIDs = {};
    var ciSheet = ss.getSheetByName(CHECKINS_SHEET);
    if (ciSheet && ciSheet.getLastRow() > 1) {
      var ciData   = ciSheet.getDataRange().getValues();
      var ciColMap = buildColMap_(ciData[0]);
      for (var r = 1; r < ciData.length; r++) {
        var id = String(ciData[r][ciColMap['CAPID']] || '').trim();
        var ts = ciData[r][ciColMap['Timestamp']];
        if (id) {
          checkedInCAPIDs[id] = ts instanceof Date
            ? Utilities.formatDate(ts, Session.getScriptTimeZone(), 'HH:mm')
            : String(ts || '').slice(11, 16); // extract HH:mm from stored string
        }
      }
    }

    // Build cadet list — student-cadet types only (Student/ES/STEM Cadet).
    var typeIdx = regColMap['AttendeeType'];
    var cadets  = [];
    for (var r = 1; r < regData.length; r++) {
      if (STUDENT_CADET_TYPES.indexOf(String(regData[r][typeIdx] || '').trim()) === -1) continue;
      var capid = String(regData[r][regColMap[CAPID_COL]] || '').trim();
      if (!capid) continue;
      var assign = assignByCAPID[capid] || { flight: '', building: '', room: '', identifier: '' };
      cadets.push({
        capid:              capid,
        nameLast:           String(regData[r][regColMap['NameLast']]            || ''),
        nameFirst:          String(regData[r][regColMap['NameFirst']]           || ''),
        unit:               String(regData[r][regColMap['Unit']]                || ''),
        attendeeType:       String(regData[r][typeIdx]                          || '').trim(),
        registrationStatus: String(regData[r][regColMap['RegistrationStatus']] || ''),
        flight:             assign.flight,
        building:           assign.building,
        room:               assign.room,
        identifier:         assign.identifier
      });
    }

    return { cadets: cadets, checkedInCAPIDs: checkedInCAPIDs };

  } catch (e) {
    return { cadets: [], checkedInCAPIDs: {}, error: e.message };
  }
}

// ── Check-in action ───────────────────────────────────────────────────────────
//
// Acquires a script lock, performs an idempotency check, then writes
// DayOf_CheckIns and the first StatusLog row in one locked critical section.
// One lock acquisition, both effects — no nested google.script.run calls needed.

function checkInCadet(capid, notes) {
  capid = String(capid || '').trim();
  notes = String(notes || '').trim();
  var workerName = getActiveUserEmail_();

  if (!capid) {
    return { success: false, error: 'CAPID is required.' };
  }

  // Server-side validation — don't trust the client's type classification.
  var ss  = SpreadsheetApp.getActiveSpreadsheet();
  var reg = getRegistrantByCapid_(ss, capid);
  if (!reg) {
    return { success: false, error: 'CAPID ' + capid + ' not found in Registrations.' };
  }
  if (STUDENT_CADET_TYPES.indexOf(reg.attendeeType) === -1) {
    return { success: false,
             error: 'CAPID ' + capid + ' is registered as ' + reg.attendeeType + ', not a student cadet.' };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server is busy — another check-in is being recorded. Please try again in a moment.' };
  }

  try {
    var ciSheet = getOrCreateSheet_(ss, CHECKINS_SHEET,
      ['Timestamp', 'CAPID', 'Name', 'Unit', 'WorkerName', 'Notes']);

    // Idempotency check inside the lock. A double-tap or network retry must not
    // produce a second check-in row for the same cadet.
    var existingTs = findCheckIn_(ciSheet, capid);
    if (existingTs !== null) {
      return { success: true, alreadyCheckedIn: true, timestamp: existingTs };
    }

    var now  = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var name = reg.nameFirst + ' ' + reg.nameLast;

    ciSheet.appendRow([now, capid, name, reg.unit, workerName, notes]);

    // First StatusLog entry: implicit Pending → Present. Same locked call as the
    // DayOf_CheckIns write so both land atomically under one lock acquisition.
    var slSheet = getOrCreateSheet_(ss, STATUSLOG_SHEET,
      ['Timestamp', 'CAPID', 'AttendeeType', 'OldStatus', 'NewStatus', 'ChangedBy']);
    slSheet.appendRow([now, capid, reg.attendeeType, '', 'Present', workerName]);

    return { success: true, alreadyCheckedIn: false, timestamp: now };

  } finally {
    lock.releaseLock();
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

function buildColMap_(headerRow) {
  var map = {};
  headerRow.forEach(function(h, i) { if (h) map[String(h).trim()] = i; });
  return map;
}

function getRegistrantByCapid_(ss, capid) {
  var sheet = ss.getSheetByName(REG_SHEET);
  if (!sheet) return null;
  var data   = sheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][colMap[CAPID_COL]] || '').trim() === capid) {
      return {
        nameFirst:    String(data[r][colMap['NameFirst']]    || ''),
        nameLast:     String(data[r][colMap['NameLast']]     || ''),
        unit:         String(data[r][colMap['Unit']]         || ''),
        attendeeType: String(data[r][colMap['AttendeeType']] || '')
      };
    }
  }
  return null;
}

// Returns the existing check-in timestamp for this CAPID, or null if not found.
function findCheckIn_(sheet, capid) {
  if (sheet.getLastRow() <= 1) return null;
  var data   = sheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);
  for (var r = 1; r < data.length; r++) {
    if (String(data[r][colMap['CAPID']] || '').trim() === capid) {
      var ts = data[r][colMap['Timestamp']];
      return ts instanceof Date
        ? Utilities.formatDate(ts, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss')
        : String(ts || '');
    }
  }
  return null;
}

function getOrCreateSheet_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  }
  return sheet;
}
