// ── Status Dashboard ──────────────────────────────────────────────────────────
//
// Read-only overview: live cadet:senior ratio plus Present/Pending/Away/O-Flight
// totals broken down by attendee type. No writes happen here — safe to
// auto-refresh and to leave open on a shared display.
//
// Reuses buildColMap_ (CheckIn.gs) and buildStatusMap_ (StatusRoster.gs) —
// StatusLog remains the single source of truth for current status, same as
// everywhere else in this project. Departed/Cancelled are intentionally not
// tracked on this dashboard (by request — only Present/Pending/Away/O-Flight).

const DASHBOARD_STATUSES = ['Present', 'Pending', 'Away', 'O-Flight'];

// Excessive-duration thresholds, hardcoded per customer decision (not
// Sheet-configurable — see CLAUDE.md Build Order item 10). O-Flight sorties
// are expected to be much shorter than a multi-hour Away.
const OFLIGHT_EXCESSIVE_HOURS = 4;
const AWAY_EXCESSIVE_HOURS    = 14;
const VISITOR_STALE_HOURS     = 8;

function getDashboardData() {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    var regSheet = ss.getSheetByName(REG_SHEET);
    if (!regSheet) {
      return { error: 'Registrations sheet not found — run an RZ sync first.' };
    }
    var regData   = regSheet.getDataRange().getValues();
    var regColMap = buildColMap_(regData[0]);
    var statusMap = buildStatusMap_(ss);

    var allTypes = CADET_TYPES.concat(['SENIOR_MEMBER']); // 5 attendee types

    var statuses = {};
    DASHBOARD_STATUSES.forEach(function(s) {
      var byType = {};
      allTypes.forEach(function(t) { byType[t] = 0; });
      statuses[s] = { TOTAL: 0, byType: byType };
    });

    var cadetsPresent = 0, seniorsPresent = 0;
    var now = new Date();
    var excessive = [];

    for (var r = 1; r < regData.length; r++) {
      var capid = String(regData[r][regColMap[CAPID_COL]]      || '').trim();
      var type  = String(regData[r][regColMap['AttendeeType']] || '').trim();
      if (!capid || !type) continue;

      var entry  = statusMap[capid];
      var status = (entry && entry.status) || 'Pending';
      var bucket = statuses[status];
      if (!bucket) continue; // Departed/Cancelled — not tracked on this dashboard

      bucket.TOTAL++;
      if (bucket.byType[type] !== undefined) bucket.byType[type]++;

      if (status === 'Present') {
        if (CADET_TYPES.indexOf(type) !== -1) cadetsPresent++;
        else if (type === 'SENIOR_MEMBER')    seniorsPresent++;
      }

      if (status === 'Away' || status === 'O-Flight') {
        var threshold = status === 'O-Flight' ? OFLIGHT_EXCESSIVE_HOURS : AWAY_EXCESSIVE_HOURS;
        var changedAt = parseLogTimestamp_(entry.lastChangeRaw);
        if (changedAt) {
          var elapsedMs = now.getTime() - changedAt.getTime();
          if (elapsedMs >= threshold * 3600000) {
            excessive.push({
              capid:        capid,
              name:         String(regData[r][regColMap['NameLast']] || '') + ', ' + String(regData[r][regColMap['NameFirst']] || ''),
              unit:         String(regData[r][regColMap['Unit']] || ''),
              attendeeType: type,
              status:       status,
              hours:        Math.floor(elapsedMs / 3600000),
              minutes:      Math.floor((elapsedMs % 3600000) / 60000)
            });
          }
        }
      }
    }

    excessive.sort(function(a, b) {
      return (b.hours * 60 + b.minutes) - (a.hours * 60 + a.minutes);
    });

    var visitors = scanVisitorLog_(ss, now);

    var ratio, ok;
    if (seniorsPresent === 0) {
      ratio = null;
      ok    = cadetsPresent === 0;
    } else {
      ratio = Math.round((cadetsPresent / seniorsPresent) * 10) / 10;
      ok    = ratio <= 12;
    }

    return {
      ratio:          { cadetsPresent: cadetsPresent, seniorsPresent: seniorsPresent, ratio: ratio, ok: ok },
      statuses:       statuses,
      excessive:      excessive,
      visitorsOnSite: visitors.onSite,
      staleVisitors:  visitors.stale
    };

  } catch (e) {
    return { error: e.message };
  }
}

// Scans VisitorLog once for both the on-site count and anyone checked in for
// longer than VISITOR_STALE_HOURS with no checkout. Reuses tsToString_
// (Visitors.gs) for the same Date-or-string handling used at check-in/out,
// and parseLogTimestamp_ (StatusRoster.gs) for the elapsed-time math — both
// already shared, and VisitorLog timestamps are written the same way
// StatusLog's are.
function scanVisitorLog_(ss, now) {
  var result = { onSite: 0, stale: [] };
  var sheet  = ss.getSheetByName(VISITOR_LOG_SHEET);
  if (!sheet || sheet.getLastRow() <= 1) return result;

  var data   = sheet.getDataRange().getValues();
  var colMap = buildColMap_(data[0]);

  for (var r = 1; r < data.length; r++) {
    var vid = String(data[r][colMap['VisitorID']] || '').trim();
    if (!vid) continue;
    if (tsToString_(data[r][colMap['CheckOutTimestamp']])) continue; // already checked out

    result.onSite++;

    var checkedInAt = parseLogTimestamp_(data[r][colMap['CheckInTimestamp']]);
    if (!checkedInAt) continue;
    var elapsedMs = now.getTime() - checkedInAt.getTime();
    if (elapsedMs < VISITOR_STALE_HOURS * 3600000) continue;

    result.stale.push({
      visitorId: vid,
      name:      String(data[r][colMap['Name']]           || ''),
      worker:    String(data[r][colMap['CheckInWorker']]  || ''),
      hours:     Math.floor(elapsedMs / 3600000),
      minutes:   Math.floor((elapsedMs % 3600000) / 60000)
    });
  }

  result.stale.sort(function(a, b) {
    return (b.hours * 60 + b.minutes) - (a.hours * 60 + a.minutes);
  });

  return result;
}
