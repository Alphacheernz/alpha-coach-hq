var SHEET_ID = '12XuihyGxss8zciG30y0HB78nvhHRmLU8R8wsF4TsCKc';
var SYNC_URL = 'https://fzwdsxhvsicnzutnwkob.supabase.co/functions/v1/placements-sync';
var SYNC_TOKEN = '__TOKEN__';
/**
 * Alpha Coach HQ — nightly placements sync (Google Apps Script)
 * Lives in the "2027 Alpha Cheer Signup form (Responses)" sheet: Extensions → Apps Script → add a file → paste.
 *
 * One-time setup:
 *  1. Project Settings (cog) → Script properties → add
 *       SYNC_URL    https://<your-project>.supabase.co/functions/v1/placements-sync
 *       SYNC_TOKEN  the same value as the PLACEMENTS_SYNC_TOKEN secret in Supabase
 *  2. Run  installPlacementsSync  once (it asks for permission) — it runs  syncPlacements  every night ~8–9pm.
 *     You can also run  syncPlacements  by hand any time.
 *
 * What it does: sends every row of the Placements tab to the app, then copies teams that are marked
 * final in the app into Tumble Placement / Placement Team 1 / Placement Team 2 — but ONLY on rows where
 * "Link Emailed" is empty. It never emails anyone; invites are still sent from the sheet's own menu.
 */
function syncPlacements() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('SYNC_URL') || SYNC_URL, token = props.getProperty('SYNC_TOKEN') || SYNC_TOKEN;
  if (!url || !token) throw new Error('Add SYNC_URL and SYNC_TOKEN in Project Settings → Script properties');
  var sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Placements');
  var vals = sh.getDataRange().getDisplayValues();
  var head = vals[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var col = function (name) { return head.indexOf(name.toLowerCase()); };
  var C = { code: col('Code'), name: col('Athlete Name'), dob: col('Date of Birth'), cg: col('Caregiver Name'),
    email: col('Caregiver Email'), phone: col('Contact Number'), tumble: col('Tumble Placement'),
    team1: col('Placement Team 1'), team2: col('Placement Team 2'), emailed: col('Link Emailed'),
    status: col('Status'), dateAccepted: col('Date Accepted'), accepted: col('Accepted Placements') };
  if (C.code < 0 || C.name < 0 || C.emailed < 0) throw new Error('Placements tab is missing Code, Athlete Name or Link Emailed');
  var rows = [], rowOf = {};
  for (var i = 1; i < vals.length; i++) {
    var o = {};
    for (var k in C) o[k] = C[k] >= 0 ? String(vals[i][C[k]] || '').trim() : '';
    if (!o.code) continue;
    rows.push(o); rowOf[o.code] = i + 1;
  }
  // skills etc. from the sign-up form, matched by athlete name
  var fr = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Form Responses 1');
  if (fr) {
    var fv = fr.getDataRange().getDisplayValues(), fh = fv[0].map(function (h) { return String(h).toLowerCase(); });
    var fc = function (re) { for (var j = 0; j < fh.length; j++) if (re.test(fh[j])) return j; return -1; };
    var F = { name: fc(/athletes? name/), level: fc(/what level/), exp: fc(/previous experience/), pos: fc(/stunting position/), flyer: fc(/flyers only/), tumble: fc(/tumble skills/) };
    var norm = function (s) { return String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z]/g, ''); };
    var byName = {};
    for (var i2 = 1; i2 < fv.length; i2++) {
      var nmv = norm(fv[i2][F.name]); if (!nmv) continue;
      var o2 = byName[nmv] || (byName[nmv] = { level: '', exp: '', pos: '', flyer: '', tumble: '' });
      ['level', 'exp', 'pos', 'flyer', 'tumble'].forEach(function (k) { var v = F[k] >= 0 ? String(fv[i2][F[k]] || '').trim() : ''; if (v && !o2[k]) o2[k] = v; });
    }
    rows.forEach(function (r) { var f = byName[norm(r.name)]; if (f) r.form = f; });
  }
  var res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json',
    headers: { 'x-sync-token': token }, payload: JSON.stringify({ rows: rows }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('App said ' + res.getResponseCode() + ': ' + res.getContentText());
  var out = JSON.parse(res.getContentText()), wrote = 0;
  (out.write || []).forEach(function (w) {
    var r = rowOf[w.code]; if (!r) return;
    if (String(sh.getRange(r, C.emailed + 1).getDisplayValue()).trim()) return; // emailed since — leave it alone
    if (C.tumble >= 0) sh.getRange(r, C.tumble + 1).setValue(w.tumble);
    if (C.team1 >= 0) sh.getRange(r, C.team1 + 1).setValue(w.team1);
    if (C.team2 >= 0) sh.getRange(r, C.team2 + 1).setValue(w.team2);
    wrote++;
  });
  console.log('Added ' + out.added + ', updated ' + out.updated + ', profiles ' + out.profiles + ', teams copied to sheet ' + wrote);
}

function installPlacementsSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'syncPlacements') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncPlacements').timeBased().everyDays(1).atHour(20).inTimezone('Pacific/Auckland').create();
}

/**
 * "Scan videos for comments": the app's button queues an athlete. This checks the queue every 10 minutes,
 * reads the Drive comments (and file descriptions) on every video in that athlete's assessment folder,
 * and sends them to the app, which sorts them into the Placement Results note boxes.
 * Needs the Drive advanced service: Services (+) → Drive API → Add.
 */
function scanVideoComments() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('SYNC_URL') || SYNC_URL, token = props.getProperty('SYNC_TOKEN') || SYNC_TOKEN;
  var call = function (body) {
    var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: { 'x-sync-token': token },
      payload: JSON.stringify(body), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('App said ' + r.getResponseCode() + ': ' + r.getContentText());
    return JSON.parse(r.getContentText());
  };
  var q = call({ action: 'scanQueue' }).queue || [];
  q.forEach(function (a) {
    var m = String(a.folder || '').match(/folders\/([\w-]+)/) || String(a.folder || '').match(/[?&]id=([\w-]+)/);
    var out = [];
    if (m) {
      var it = DriveApp.getFolderById(m[1]).getFiles();
      while (it.hasNext()) {
        var f = it.next(), name = f.getName();
        var d = String(f.getDescription() || '').trim();
        if (d) out.push({ file: name, text: d, by: 'description' });
        var tok;
        do {
          var page = Drive.Comments.list(f.getId(), { fields: 'nextPageToken,comments(content,quotedFileContent,author(displayName),createdTime,deleted,replies(content,deleted))', pageSize: 100, pageToken: tok });
          (page.comments || []).forEach(function (c) {
            if (c.deleted) return;
            var txt = String(c.content || '');
            (c.replies || []).forEach(function (rp) { if (!rp.deleted && rp.content) txt += '\n' + rp.content; });
            out.push({ file: name, text: txt, quote: c.quotedFileContent ? c.quotedFileContent.value : '', by: c.author ? c.author.displayName : '', at: c.createdTime });
          });
          tok = page.nextPageToken;
        } while (tok);
      }
    }
    call({ action: 'scanResult', id: a.id, comments: out });
    console.log(a.name + ': ' + out.length + ' comments');
  });
}

function installCommentScan() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'scanVideoComments') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('scanVideoComments').timeBased().everyMinutes(10).create();
}
