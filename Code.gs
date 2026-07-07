function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Encampment')
    .addItem('Sync RZ Export…', 'showSyncDialog')
    .addToUi();
}
