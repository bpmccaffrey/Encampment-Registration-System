// Shared helpers (buildColMap_, getOrCreateSheet_) are declared in CheckIn.gs
// and available in this shared scope.

const VISITOR_LOG_SHEET = 'VisitorLog';

// ── Page-load data ────────────────────────────────────────────────────────────
//
// Returns visitors currently on site (no CheckOutTimestamp) and those who
// departed today. No Date objects in the return value.

function getVisitorPageData() {
  try {
    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(VISITOR_LOG_SHEET);

    if (!sheet || sheet.getLastRow() <= 1) {
      return { active: [], departed: [] };
    }

    var data   = sheet.getDataRange().getValues();
    var colMap = buildColMap_(data[0]);
    var today  = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

    var active   = [];
    var departed = [];

    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      var vid = String(row[colMap['VisitorID']] || '').trim();
      if (!vid) continue;

      var ciTs  = row[colMap['CheckInTimestamp']];
      var coTs  = row[colMap['CheckOutTimestamp']];
      var ciStr = tsToString_(ciTs);
      var coStr = tsToString_(coTs);

      var entry = {
        visitorId:         vid,
        name:              String(row[colMap['Name']]            || ''),
        checkInTimestamp:  ciStr.slice(11, 16),  // HH:MM
        checkInWorker:     String(row[colMap['CheckInWorker']]   || ''),
        checkOutTimestamp: coStr ? coStr.slice(11, 16) : '',
        checkOutWorker:    String(row[colMap['CheckOutWorker']]  || '')
      };

      if (!coStr) {
        active.push(entry);
      } else if (coStr.startsWith(today)) {
        departed.push(entry);
      }
    }

    return { active: active, departed: departed };

  } catch (e) {
    return { active: [], departed: [], error: e.message };
  }
}

// ── Check in a visitor ────────────────────────────────────────────────────────
//
// Generates a unique Visitor ID (V + 5 random digits), then appends a new
// VisitorLog row under a script lock. The ID generation and write are inside
// the lock so two concurrent check-ins can't collide on the same ID.

function checkInVisitor(name, workerName) {
  name       = String(name       || '').trim();
  workerName = String(workerName || '').trim();

  if (!name || !workerName) {
    return { success: false, error: 'Visitor name and worker name are required.' };
  }

  var ss   = SpreadsheetApp.getActiveSpreadsheet();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server busy — please try again in a moment.' };
  }

  try {
    var sheet = getOrCreateSheet_(ss, VISITOR_LOG_SHEET,
      ['VisitorID', 'Name', 'CheckInTimestamp', 'CheckInWorker', 'CheckOutTimestamp', 'CheckOutWorker']);

    var vid = generateVisitorId_(sheet);
    var now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');

    sheet.appendRow([vid, name, now, workerName, '', '']);

    return { success: true, visitorId: vid, timestamp: now };

  } finally {
    lock.releaseLock();
  }
}

// ── Check out a visitor ───────────────────────────────────────────────────────
//
// Finds the open (not-yet-checked-out) row for the given Visitor ID and writes
// the checkout timestamp and worker. Returns alreadyCheckedOut: true if the row
// was already closed — idempotency for double-clicks or retries.

function checkOutVisitor(visitorId, workerName) {
  visitorId  = String(visitorId  || '').trim();
  workerName = String(workerName || '').trim();

  if (!visitorId || !workerName) {
    return { success: false, error: 'Visitor ID and worker name are required.' };
  }

  var ss   = SpreadsheetApp.getActiveSpreadsheet();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server busy — please try again in a moment.' };
  }

  try {
    var sheet = ss.getSheetByName(VISITOR_LOG_SHEET);
    if (!sheet || sheet.getLastRow() <= 1) {
      return { success: false, error: 'Visitor ID ' + visitorId + ' not found.' };
    }

    var data   = sheet.getDataRange().getValues();
    var colMap = buildColMap_(data[0]);

    var openRow         = -1;
    var closedTimestamp = null;

    for (var r = 1; r < data.length; r++) {
      if (String(data[r][colMap['VisitorID']] || '').trim() !== visitorId) continue;
      var coStr = tsToString_(data[r][colMap['CheckOutTimestamp']]);
      if (!coStr) {
        openRow = r + 1; // 1-based sheet row
        break;
      }
      closedTimestamp = coStr; // record in case we need to report it
    }

    if (openRow === -1) {
      if (closedTimestamp) {
        return { success: true, alreadyCheckedOut: true, checkOutTimestamp: closedTimestamp };
      }
      return { success: false, error: 'Visitor ID ' + visitorId + ' not found.' };
    }

    var now      = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var coTsCol  = colMap['CheckOutTimestamp'] + 1; // convert to 1-based
    var coWkrCol = colMap['CheckOutWorker']    + 1;

    sheet.getRange(openRow, coTsCol).setValue(now);
    sheet.getRange(openRow, coWkrCol).setValue(workerName);

    return { success: true, alreadyCheckedOut: false, timestamp: now };

  } finally {
    lock.releaseLock();
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

// Generates a unique V + 5-digit random ID. Called inside the check-in lock
// so the uniqueness check and write are atomic.
function generateVisitorId_(sheet) {
  var existing = {};
  if (sheet.getLastRow() > 1) {
    var data   = sheet.getDataRange().getValues();
    var colMap = buildColMap_(data[0]);
    for (var r = 1; r < data.length; r++) {
      var id = String(data[r][colMap['VisitorID']] || '').trim();
      if (id) existing[id] = true;
    }
  }
  var id;
  do {
    id = 'V' + String(Math.floor(Math.random() * 100000)).padStart(5, '0');
  } while (existing[id]);
  return id;
}

// Converts a cell value (Date object or stored string) to a yyyy-MM-dd HH:mm:ss
// string, or returns '' for blank/null. Avoids the Apps Script silent-null bug.
function tsToString_(val) {
  if (!val && val !== 0) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  }
  return String(val).trim();
}
