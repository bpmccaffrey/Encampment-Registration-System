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

    for (var r = 1; r < regData.length; r++) {
      var capid = String(regData[r][regColMap[CAPID_COL]]      || '').trim();
      var type  = String(regData[r][regColMap['AttendeeType']] || '').trim();
      if (!capid || !type) continue;

      var status = (statusMap[capid] && statusMap[capid].status) || 'Pending';
      var bucket  = statuses[status];
      if (!bucket) continue; // Departed/Cancelled — not tracked on this dashboard

      bucket.TOTAL++;
      if (bucket.byType[type] !== undefined) bucket.byType[type]++;

      if (status === 'Present') {
        if (CADET_TYPES.indexOf(type) !== -1) cadetsPresent++;
        else if (type === 'SENIOR_MEMBER')    seniorsPresent++;
      }
    }

    var ratio, ok;
    if (seniorsPresent === 0) {
      ratio = null;
      ok    = cadetsPresent === 0;
    } else {
      ratio = Math.round((cadetsPresent / seniorsPresent) * 10) / 10;
      ok    = ratio <= 12;
    }

    return {
      ratio:    { cadetsPresent: cadetsPresent, seniorsPresent: seniorsPresent, ratio: ratio, ok: ok },
      statuses: statuses
    };

  } catch (e) {
    return { error: e.message };
  }
}
