// Add as a file (Notes.gs) in the "Alpha Coach HQ – nightly placements sync" Apps Script project.
// Run installNotesSync once. It then sends the coach-notes Summaries to HQ every hour.
var NOTES_SHEET_ID = '18C_LxxrC5Mk0balIGdd8vNWEkcuzL64qqJdYMoBJy6A';
function syncCoachNotes() {
var url = SYNC_URL.replace('placements-sync', 'notes-sync');
var v = SpreadsheetApp.openById(NOTES_SHEET_ID).getSheetByName('Summaries').getDataRange().getDisplayValues();
var rows = [];
for (var i = 1; i < v.length; i++) { if (v[i][2] && v[i][3]) rows.push({ key: v[i][0], team: v[i][1], athlete: v[i][2], summary: v[i][3], updated: v[i][4], coaches: v[i][5] }); }
var sk = SpreadsheetApp.openById(NOTES_SHEET_ID).getSheetByName('Skills');
var skills = [];
if (sk) { var w = sk.getDataRange().getDisplayValues(); for (var j = 1; j < w.length; j++) if (w[j][2]) skills.push({ team: w[j][1], athlete: w[j][2], item: w[j][3], selected: w[j][4], rating: w[j][5], comment: w[j][6] }); }
var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: { 'x-sync-token': SYNC_TOKEN }, payload: JSON.stringify({ rows: rows, skills: skills }), muteHttpExceptions: true });
console.log(r.getResponseCode() + ' ' + r.getContentText());
}
function installNotesSync() {
ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncCoachNotes') ScriptApp.deleteTrigger(t); });
ScriptApp.newTrigger('syncCoachNotes').timeBased().everyHours(1).create();
}
