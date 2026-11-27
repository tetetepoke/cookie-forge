/* COOKIE FORGE - mesh generation worker (keeps the UI responsive) */
'use strict';
var loadError = null;
try {
  importScripts('../vendor/clipper.js', '../vendor/earcut.min.js', 'geometry.js');
} catch (e) { loadError = String(e && e.message || e); }

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.cmd === 'ping') {
    self.postMessage({ type: 'pong', ok: !loadError && !!self.CFGeometry && !!self.ClipperLib && !!self.earcut, error: loadError });
    return;
  }
  if (msg.cmd !== 'build') return;
  var id = msg.id;
  try {
    if (loadError) throw new Error('ライブラリ読み込み失敗: ' + loadError);
    var res = self.CFGeometry.buildAll(msg.input, function (p, label) { self.postMessage({ type: 'progress', id: id, p: p, label: label }); });
    var transfer = [];
    ['cutter', 'stamp', 'cookie', 'cutterPrint', 'stampPrint'].forEach(function (k) {
      var m = res[k];
      if (k === 'cutterPrint' || k === 'stampPrint') { m.indices = m.indices.slice(); } // indices shared with preview mesh; copy to transfer both
      transfer.push(m.positions.buffer, m.indices.buffer);
    });
    self.postMessage({ type: 'done', id: id, result: res }, transfer);
  } catch (e) {
    self.postMessage({ type: 'error', id: id, error: String(e && e.message || e), stack: e && e.stack });
  }
};
