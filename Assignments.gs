// Shared constants (REG_SHEET, CAPID_COL) and helpers (buildColMap_,
// getOrCreateSheet_, getRegistrantByCapid_) are declared in SyncRZ.gs
// and CheckIn.gs and available in this shared scope.

const ASSIGNMENTS_SHEET  = 'Assignments';
const ROOM_GENDER_SHEET  = 'RoomGenderConfig';

// ── Page-load data ────────────────────────────────────────────────────────────
//
// Returns every registrant (all types) with current assignment joined in.
// Gender is included — the confirmation screen must show it in every save flow.

function getAssignmentPageData() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) {
      return { people: [], error: 'Registrations sheet not found — run an RZ sync first.' };
    }
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);

    var assignByCAPID = {};
    var assignSheet   = ss.getSheetByName(ASSIGNMENTS_SHEET);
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

    var people = [];
    for (var r = 1; r < regData.length; r++) {
      var row          = regData[r];
      var capid        = String(row[regColMap[CAPID_COL]]       || '').trim();
      var attendeeType = String(row[regColMap['AttendeeType']]  || '').trim();
      if (!capid || !attendeeType) continue;
      var a = assignByCAPID[capid] || { flight: '', building: '', room: '', identifier: '' };
      people.push({
        capid:        capid,
        nameLast:     String(row[regColMap['NameLast']]  || ''),
        nameFirst:    String(row[regColMap['NameFirst']] || ''),
        unit:         String(row[regColMap['Unit']]      || ''),
        gender:       String(row[regColMap['Gender']]    || ''),
        attendeeType: attendeeType,
        flight:       a.flight,
        building:     a.building,
        room:         a.room,
        identifier:   a.identifier
      });
    }

    return { people: people };

  } catch (e) {
    return { people: [], error: e.message };
  }
}

// ── Validate an assignment (no write) ─────────────────────────────────────────
//
// Called from the client when the confirmation modal opens, before any save.
// Loads Registrations and Assignments once to perform all three checks, all
// warning-only — staff can override any of them and proceed:
//   1. Cadet/senior room separation — warning only (e.g. a senior parent rooming with their cadet)
//   2. Room occupancy cap (>2 — 2 bunks per room) — warning only
//   3. Gender/room config mismatch — warning only
// Returns a plain object with no Date objects.

function checkAssignment(capid, building, room) {
  capid    = String(capid    || '').trim();
  building = String(building || '').trim();
  room     = String(room     || '').trim();

  var result = {
    success:             true,
    cadetSeniorWarning:  null,
    occupancyWarning:    null,
    genderWarning:       null
  };

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // Load Registrations once into a map for fast occupant-type lookups below.
    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) return { success: false, error: 'Registrations not found.' };
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);
    var regByCapid = {};
    for (var r = 1; r < regData.length; r++) {
      var id = String(regData[r][regColMap[CAPID_COL]] || '').trim();
      if (id) {
        regByCapid[id] = {
          nameFirst:    String(regData[r][regColMap['NameFirst']]    || ''),
          nameLast:     String(regData[r][regColMap['NameLast']]     || ''),
          gender:       String(regData[r][regColMap['Gender']]       || ''),
          attendeeType: String(regData[r][regColMap['AttendeeType']] || '')
        };
      }
    }

    var person = regByCapid[capid];
    if (!person) return { success: false, error: 'CAPID ' + capid + ' not found.' };

    // No room specified — only flight is being set, no room checks apply.
    if (!building || !room) return result;

    // Collect current occupants of this room, excluding the person being assigned
    // (so editing your own existing assignment doesn't flag yourself).
    var roomOccupants = [];
    var assignSheet   = ss.getSheetByName(ASSIGNMENTS_SHEET);
    if (assignSheet && assignSheet.getLastRow() > 1) {
      var aData   = assignSheet.getDataRange().getValues();
      var aColMap = buildColMap_(aData[0]);
      for (var r = 1; r < aData.length; r++) {
        var occId   = String(aData[r][aColMap['CAPID']]     || '').trim();
        var occBldg = String(aData[r][aColMap['Building']] || '').trim();
        var occRm   = String(aData[r][aColMap['Room']]     || '').trim();
        if (!occId || occId === capid) continue;
        if (occBldg.toLowerCase() !== building.toLowerCase() ||
            occRm.toLowerCase()   !== room.toLowerCase()) continue;
        var occReg = regByCapid[occId];
        roomOccupants.push({
          name: occReg ? (occReg.nameFirst + ' ' + occReg.nameLast) : occId,
          type: occReg ? occReg.attendeeType : ''
        });
      }
    }

    // ── 1. Cadet/senior separation (warning only — e.g. a senior parent rooming ──
    //      with their own cadet is legitimate; staff can confirm and proceed) ────
    var isCadet  = CADET_TYPES.indexOf(person.attendeeType) !== -1;
    var isSenior = person.attendeeType === 'SENIOR_MEMBER';

    for (var i = 0; i < roomOccupants.length; i++) {
      var occ        = roomOccupants[i];
      var occIsCadet = CADET_TYPES.indexOf(occ.type) !== -1;
      var occIsSenior = occ.type === 'SENIOR_MEMBER';
      if ((isSenior && occIsCadet) || (isCadet && occIsSenior)) {
        result.cadetSeniorWarning =
          building + ' / Room ' + room + ' already contains ' +
          (occIsCadet ? 'a cadet' : 'a senior member') + ', ' + occ.name + '. ' +
          'Confirm this pairing is intentional (e.g. a parent rooming with their own cadet).';
        break; // One warning is enough — still fall through to the other checks below.
      }
    }

    // ── 2. Occupancy warning ──────────────────────────────────────────────────
    if (roomOccupants.length >= 2) {
      result.occupancyWarning = building + ' / Room ' + room + ' already has ' +
        roomOccupants.length + ' people assigned (maximum: 2 bunks per room).';
    }

    // ── 3. Gender mismatch warning ────────────────────────────────────────────
    var allowedGender = getRoomGenderConfig_(ss, building, room);
    if (allowedGender && person.gender &&
        allowedGender.toLowerCase() !== person.gender.toLowerCase()) {
      result.genderWarning =
        building + ' / Room ' + room + ' is configured as ' + allowedGender + '. ' +
        'This record\'s Gender field shows ' + person.gender + '. ' +
        'Confirm assignment?';
    }

    return result;

  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ── Save an assignment ────────────────────────────────────────────────────────
//
// Always re-validates the cadet/senior rule inside the lock — warnings (gender,
// occupancy) are advisory and were already shown to staff before they confirmed.
// Upserts: updates the existing row if the CAPID already has one, appends otherwise.

function saveAssignment(capid, flight, building, room, identifier) {
  capid      = String(capid      || '').trim();
  flight     = String(flight     || '').trim();
  building   = String(building   || '').trim();
  room       = String(room       || '').trim();
  identifier = String(identifier || '').trim();
  var workerName = getActiveUserEmail_();

  if (!capid) {
    return { success: false, error: 'CAPID is required.' };
  }

  var ss  = SpreadsheetApp.getActiveSpreadsheet();
  var reg = getRegistrantByCapid_(ss, capid);
  if (!reg) return { success: false, error: 'CAPID ' + capid + ' not found.' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { success: false, error: 'Server busy — please try again in a moment.' };
  }

  try {
    // Re-validate inside the lock in case the room/registrant data changed between
    // the client-side check and this write. All checks are warning-only — staff
    // already saw and confirmed any warnings before reaching this save.
    if (building && room) {
      var check = checkAssignment(capid, building, room);
      if (!check.success) return { success: false, error: check.error };
    }

    var now         = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
    var assignSheet = getOrCreateSheet_(ss, ASSIGNMENTS_SHEET,
      ['CAPID', 'Flight', 'Building', 'Room', 'Identifier', 'LastUpdated', 'UpdatedBy']);

    var data     = assignSheet.getDataRange().getValues();
    var colMap   = buildColMap_(data[0]);
    var sheetRow = -1;
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][colMap['CAPID']] || '').trim() === capid) {
        sheetRow = r + 1; // convert to 1-based sheet row
        break;
      }
    }

    // Written by column name, not fixed position, so this still lands correctly
    // even on a pre-existing sheet whose header order differs from the list above
    // (e.g. Identifier added later via a manual header edit rather than at creation).
    var rowData = new Array(Object.keys(colMap).length);
    rowData[colMap['CAPID']]      = capid;
    rowData[colMap['Flight']]     = flight;
    rowData[colMap['Building']]   = building;
    rowData[colMap['Room']]       = room;
    if (colMap['Identifier'] !== undefined) rowData[colMap['Identifier']] = identifier;
    rowData[colMap['LastUpdated']] = now;
    rowData[colMap['UpdatedBy']]   = workerName;

    if (sheetRow > 0) {
      assignSheet.getRange(sheetRow, 1, 1, rowData.length).setValues([rowData]);
    } else {
      assignSheet.appendRow(rowData);
    }

    return { success: true, timestamp: now };

  } finally {
    lock.releaseLock();
  }
}

// ── Room conflict scan ────────────────────────────────────────────────────────
//
// Review report: finds any Building+Room that contains both a senior member
// and a cadet (of either type), so staff can double-check each pairing is
// intentional (e.g. a parent rooming with their own cadet). The cadet/senior
// rule is warning-only at point of entry, not a block — this scan is a
// convenience for spotting all such rooms at once, not a violation report.
// Called from the UI on demand.

function scanRoomConflicts() {
  try {
    var ss          = SpreadsheetApp.getActiveSpreadsheet();
    var assignSheet = ss.getSheetByName(ASSIGNMENTS_SHEET);
    if (!assignSheet || assignSheet.getLastRow() <= 1) return { conflicts: [] };

    var aData   = assignSheet.getDataRange().getValues();
    var aColMap = buildColMap_(aData[0]);

    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) return { conflicts: [], error: 'Registrations not found.' };
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);
    var regByCapid = {};
    for (var r = 1; r < regData.length; r++) {
      var id = String(regData[r][regColMap[CAPID_COL]] || '').trim();
      if (id) {
        regByCapid[id] = {
          nameFirst:    String(regData[r][regColMap['NameFirst']]    || ''),
          nameLast:     String(regData[r][regColMap['NameLast']]     || ''),
          attendeeType: String(regData[r][regColMap['AttendeeType']] || '')
        };
      }
    }

    // Group assignments by Building+Room
    var roomMap = {};
    for (var r = 1; r < aData.length; r++) {
      var capid = String(aData[r][aColMap['CAPID']]     || '').trim();
      var bldg  = String(aData[r][aColMap['Building']] || '').trim();
      var rm    = String(aData[r][aColMap['Room']]     || '').trim();
      if (!capid || !bldg || !rm) continue;
      var key = bldg + '\t' + rm;
      if (!roomMap[key]) roomMap[key] = { building: bldg, room: rm, occupants: [] };
      var reg = regByCapid[capid];
      roomMap[key].occupants.push({
        capid: capid,
        name:  reg ? (reg.nameFirst + ' ' + reg.nameLast) : capid,
        type:  reg ? reg.attendeeType : 'UNKNOWN'
      });
    }

    var conflicts = [];
    Object.keys(roomMap).forEach(function(key) {
      var rm        = roomMap[key];
      var hasCadet  = rm.occupants.some(function(o) {
        return CADET_TYPES.indexOf(o.type) !== -1;
      });
      var hasSenior = rm.occupants.some(function(o) { return o.type === 'SENIOR_MEMBER'; });
      if (hasCadet && hasSenior) conflicts.push(rm);
    });

    return { conflicts: conflicts };

  } catch (e) {
    return { conflicts: [], error: e.message };
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

function getRoomGenderConfig_(ss, building, room) {
  var sheet = ss.getSheetByName(ROOM_GENDER_SHEET);
  if (!sheet || sheet.getLastRow() <= 1) return null;
  var data   = sheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);
  for (var r = 1; r < data.length; r++) {
    var bldg = String(data[r][colMap['Building']] || '').trim();
    var rm   = String(data[r][colMap['Room']]     || '').trim();
    if (bldg.toLowerCase() === building.toLowerCase() &&
        rm.toLowerCase()   === room.toLowerCase()) {
      return String(data[r][colMap['AllowedGender']] || '').trim() || null;
    }
  }
  return null;
}
