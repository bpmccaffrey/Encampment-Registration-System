function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Encampment')
    .addItem('Sync RZ Export…', 'showSyncDialog')
    .addToUi();
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('CheckInPage')
    .setTitle('MAWG Encampment 2026 — Check-In')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}
