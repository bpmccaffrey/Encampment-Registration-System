function getSpreadsheetUrl() {
  return SpreadsheetApp.getActiveSpreadsheet().getUrl();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Encampment')
    .addItem('Sync RZ Export…', 'showSyncDialog')
    .addToUi();
}

function doGet(e) {
  var page = (e && e.parameter && e.parameter.page) || 'checkin';
  if (page === 'home') {
    return HtmlService.createHtmlOutputFromFile('LandingPage')
      .setTitle('MAWG Encampment 2026')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'roster') {
    return HtmlService.createHtmlOutputFromFile('StatusRosterPage')
      .setTitle('MAWG Encampment 2026 — Status Roster')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'assignments') {
    return HtmlService.createHtmlOutputFromFile('AssignmentsPage')
      .setTitle('MAWG Encampment 2026 — Assignments')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  if (page === 'visitors') {
    return HtmlService.createHtmlOutputFromFile('VisitorsPage')
      .setTitle('MAWG Encampment 2026 — Visitor Check-In')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }
  return HtmlService.createHtmlOutputFromFile('CheckInPage')
    .setTitle('MAWG Encampment 2026 — Check-In')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}
