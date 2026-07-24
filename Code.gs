function getSpreadsheetUrl() {
  return SpreadsheetApp.getActiveSpreadsheet().getUrl();
}

// Email of the person currently accessing the web app (relies on the
// "Execute as: User accessing the web app" deployment mode — see CLAUDE.md
// Access Control). Used to attribute every write automatically instead of a
// manually-typed worker identifier, which staff could mistype or leave blank.
function getActiveUserEmail_() {
  return Session.getActiveUser().getEmail() || 'unknown';
}

// Public — callable from the client via google.script.run, for the read-only
// "Signed in as" header display.
function getCurrentUserEmail() {
  return getActiveUserEmail_();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Encampment')
    .addItem('Sync RZ Export…', 'showSyncDialog')
    .addItem('Import Assignments CSV…', 'showImportAssignmentsDialog')
    .addToUi();
}

// Uses createTemplateFromFile().evaluate() (not createHtmlOutputFromFile) so each
// page's <?= appUrl ?> scriptlet can inject the real deployed web app URL at render
// time — a relative href like "?page=roster" resolves against the sandboxed
// googleusercontent.com iframe the content actually loads in, not the visible
// .../exec URL, so cross-page nav links silently break without this.
function doGet(e) {
  var page = (e && e.parameter && e.parameter.page) || 'checkin';
  if (page === 'home') {
    return HtmlService.createTemplateFromFile('LandingPage').evaluate()
      .setTitle('MAWG Encampment 2026')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'roster') {
    return HtmlService.createTemplateFromFile('StatusRosterPage').evaluate()
      .setTitle('MAWG Encampment 2026 — Status Roster')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'dashboard') {
    return HtmlService.createTemplateFromFile('DashboardPage').evaluate()
      .setTitle('MAWG Encampment 2026 — Dashboard')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'assignments') {
    return HtmlService.createTemplateFromFile('AssignmentsPage').evaluate()
      .setTitle('MAWG Encampment 2026 — Assignments')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'visitors') {
    return HtmlService.createTemplateFromFile('VisitorsPage').evaluate()
      .setTitle('MAWG Encampment 2026 — Visitor Check-In')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  return HtmlService.createTemplateFromFile('CheckInPage').evaluate()
    .setTitle('MAWG Encampment 2026 — Check-In')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}
