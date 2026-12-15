/**
 * "Scan videos for comments": the app's button queues an athlete. This checks the queue every 10 minutes,
 * reads the Drive comments (and file descriptions) on every video in that athlete's assessment folder,
 * and sends them to the app, which sorts them into the Placement Results note boxes.
 * Add it as a second file (Scan.gs) next to Code.gs in the same Apps Script project, then run installCommentScan once.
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
          var page = JSON.parse(UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + f.getId() + '/comments?pageSize=100&fields=' + encodeURIComponent('nextPageToken,comments(content,quotedFileContent,author(displayName),createdTime,deleted,replies(content,deleted))') + (tok ? '&pageToken=' + tok : ''), { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getContentText());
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
