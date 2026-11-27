/* COOKIE FORGE - main application (ES module) */
import * as THREE from '../vendor/three.module.min.js';
import { OrbitControls } from '../vendor/OrbitControls.js';

window.CF_APP_STARTED = true;
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

// ------------------------------------------------------------------ params
const PARAM_DEFS = [
  { k: 'widthMm', label: 'クッキー最大幅', v: 70, min: 20, max: 250, step: 1 },
  { k: 'heightMm', label: 'クッキー高さ(縦)', v: 70, min: 20, max: 250, step: 1 },
  { k: 'cutterH', label: 'CUTTERの高さ', v: 15, min: 6, max: 40, step: 0.5, sec: true },
  { k: 'wallT', label: 'CUTTERの壁厚', v: 1.2, min: 0.4, max: 4, step: 0.1 },
  { k: 'tipT', label: '刃先の厚み', v: 0.5, min: 0.2, max: 2, step: 0.05 },
  { k: 'flangeW', label: 'フランジの幅', v: 4, min: 0, max: 15, step: 0.5 },
  { k: 'flangeT', label: 'フランジの厚み', v: 2, min: 0.6, max: 6, step: 0.1 },
  { k: 'stampBase', label: 'STAMPのベース厚', v: 3, min: 1, max: 8, step: 0.1, sec: true },
  { k: 'patternH', label: '模様の高さ', v: 2, min: 0.4, max: 6, step: 0.1 },
  { k: 'lineW', label: '模様の線幅', v: 1, min: 0.4, max: 4, step: 0.1 },
  { k: 'handleH', label: '持ち手の高さ', v: 10, min: 2, max: 30, step: 0.5 },
  { k: 'clearance', label: '片側クリアランス', v: 0.5, min: 0.05, max: 3, step: 0.05 },
];
const TRACE_DEFS = { removeBg: true, bgTol: 40, threshold: 110, noise: 1, smooth: 2, edge: 1.5, invertInk: false, res: isMobile ? 600 : 600 };
const STORE_KEY = 'cookieforge.v1';

const state = {
  params: Object.fromEntries(PARAM_DEFS.map((d) => [d.k, d.v])),
  aspectLock: true, handleStyle: 'dome', invertPattern: false,
  trace: { ...TRACE_DEFS },
  img: null,          // {data,width,height} analysis buffer
  srcCanvas: null,    // display canvas
  traceRes: null, edits: null, undo: [], tool: 'none',
  result: null, resultParamsKey: null, mode: 'assembled', steps: new Set(),
  generating: false,
};

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!s) return;
    for (const d of PARAM_DEFS) if (typeof s.params?.[d.k] === 'number' && isFinite(s.params[d.k])) state.params[d.k] = s.params[d.k];
    if (typeof s.aspectLock === 'boolean') state.aspectLock = s.aspectLock;
    if (s.handleStyle === 'dome' || s.handleStyle === 'knob') state.handleStyle = s.handleStyle;
    if (typeof s.invertPattern === 'boolean') state.invertPattern = s.invertPattern;
    if (s.trace) for (const k of Object.keys(TRACE_DEFS)) if (typeof s.trace[k] === typeof TRACE_DEFS[k]) state.trace[k] = s.trace[k];
  } catch (e) { /* ignore broken storage */ }
}
function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ params: state.params, aspectLock: state.aspectLock, handleStyle: state.handleStyle, invertPattern: state.invertPattern, trace: state.trace })); } catch (e) { /* private mode */ }
}

// ------------------------------------------------------------------ steps
function setStep(name, done = true) {
  if (done) state.steps.add(name); else state.steps.delete(name);
  const order = ['image', 'trace', 'design', 'preview', 'export'];
  let active = order.find((s) => !state.steps.has(s)) || 'export';
  for (const li of $$('#steps li')) {
    li.classList.toggle('done', state.steps.has(li.dataset.step));
    li.classList.toggle('active', li.dataset.step === active);
  }
}

// ------------------------------------------------------------------ diagnostics
const diag = [];
function addDiag(label, ok, detail) {
  diag.push({ label, ok, detail });
  const ul = $('#diagList');
  ul.innerHTML = diag.map((d) => `<li class="${d.ok ? 'ok' : 'ng'}">${d.ok ? '✓' : '✗'} ${d.label}${d.detail ? ' — ' + d.detail : ''}</li>`).join('');
}
function setBoot(ok, txt) {
  const p = $('#bootPill'); p.classList.toggle('ok', ok); p.classList.toggle('err', !ok); p.querySelector('.txt').textContent = txt;
}

// ------------------------------------------------------------------ worker
let worker = null, workerOk = false, jobId = 0, pending = null;
function startWorker() {
  return new Promise((resolve) => {
    try {
      if (worker) worker.terminate();
      worker = new Worker('js/worker.js');
      const to = setTimeout(() => { workerOk = false; resolve(false); }, 5000);
      worker.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === 'pong') { clearTimeout(to); workerOk = !!m.ok; if (!m.ok) console.warn(m.error); resolve(workerOk); return; }
        if (!pending || m.id !== pending.id) return;
        if (m.type === 'progress') pending.onProgress(m.p, m.label);
        else if (m.type === 'done') { const p = pending; pending = null; p.resolve(m.result); }
        else if (m.type === 'error') { const p = pending; pending = null; p.reject(new Error(m.error)); }
      };
      worker.onerror = (e) => { clearTimeout(to); workerOk = false; if (pending) { const p = pending; pending = null; p.reject(new Error('Worker error: ' + (e.message || ''))); } resolve(false); };
      worker.postMessage({ cmd: 'ping' });
    } catch (e) { workerOk = false; resolve(false); }
  });
}
function runBuild(input, onProgress) {
  if (workerOk) {
    return new Promise((resolve, reject) => {
      const id = ++jobId;
      const timer = setTimeout(() => { if (pending && pending.id === id) { pending = null; startWorker(); reject(new Error('処理がタイムアウトしました（90秒）。解析解像度を下げるか、画像を単純にしてください。')); } }, 90000);
      pending = { id, onProgress, resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      worker.postMessage({ cmd: 'build', id, input });
    });
  }
  // fallback: main thread (yield first so the progress UI paints)
  return new Promise((resolve, reject) => {
    onProgress(3, 'メインスレッドで生成中（Worker非対応）');
    setTimeout(() => { try { resolve(window.CFGeometry.buildAll(input, onProgress)); } catch (e) { reject(e); } }, 60);
  });
}
function cancelBuild() {
  if (pending) { const p = pending; pending = null; p.reject(new Error('中止しました')); }
  startWorker();
}

// ------------------------------------------------------------------ image loading
const SAMPLES = [
  { f: 'circle.svg', n: '円形' }, { f: 'star.svg', n: '星形' }, { f: 'heart.svg', n: 'ハート' },
  { f: 'bear.svg', n: '動物の顔' }, { f: 'robot.svg', n: 'キャラクター' }, { f: 'logo.svg', n: '文字ロゴ' },
];
function buildSamples() {
  const box = $('#samples');
  box.innerHTML = SAMPLES.map((s) => `<button type="button" data-f="${s.f}" title="${s.n}" aria-label="サンプル: ${s.n}"><img src="samples/${s.f}" alt="${s.n}" loading="lazy"></button>`).join('');
  const lab = document.createElement('div'); lab.className = 'samples-label'; lab.textContent = 'サンプル：円形 / 星形 / ハート / 動物の顔 / キャラクター / 文字ロゴ';
  box.after(lab);
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      const res = await fetch('samples/' + b.dataset.f);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      await loadFile(new File([blob], b.dataset.f, { type: 'image/svg+xml' }));
    } catch (err) { showError('サンプル読み込みに失敗しました: ' + err.message); }
  });
}

function fixSvgSize(text) {
  // Safari needs explicit width/height on SVG images
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error('SVGを解析できません');
  let w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (!(w > 0 && h > 0) || /%/.test(svg.getAttribute('width') || '')) {
    if (vb.length === 4 && vb[2] > 0) { w = vb[2]; h = vb[3]; } else { w = 1000; h = 1000; }
  }
  const scale = 1200 / Math.max(w, h);
  svg.setAttribute('width', String(Math.round(w * scale))); svg.setAttribute('height', String(Math.round(h * scale)));
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  return new XMLSerializer().serializeToString(svg);
}

function loadImageEl(url) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('画像をデコードできませんでした（形式未対応または破損）'));
    im.src = url;
  });
}

async function loadFile(file) {
  if (!file) return;
  const name = (file.name || '').toLowerCase();
  const isSvg = file.type === 'image/svg+xml' || name.endsWith('.svg');
  if (!isSvg && !/^image\/(png|jpe?g|webp)$/.test(file.type) && !/\.(png|jpe?g|webp)$/.test(name)) { showError('対応形式は PNG / JPEG / WebP / SVG です。'); return; }
  if (file.size > 25 * 1024 * 1024) { showError('ファイルが大きすぎます（25MBまで）。'); return; }
  let url;
  try {
    if (isSvg) url = URL.createObjectURL(new Blob([fixSvgSize(await file.text())], { type: 'image/svg+xml' }));
    else url = URL.createObjectURL(file);
    const im = await loadImageEl(url);
    const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
    if (!iw || !ih) throw new Error('画像サイズを取得できません');
    // display copy (≤1200px) — big photos are downscaled immediately to save iPhone memory
    const ds = Math.min(1, 1200 / Math.max(iw, ih));
    const src = document.createElement('canvas'); src.width = Math.max(1, Math.round(iw * ds)); src.height = Math.max(1, Math.round(ih * ds));
    src.getContext('2d').drawImage(im, 0, 0, src.width, src.height);
    state.srcCanvas = src;
    state.edits = null; state.undo = [];
    prepareAnalysis();
    setStep('image'); setStep('trace', false); setStep('preview', false); setStep('export', false);
    $('#traceEmpty').hidden = true;
    scheduleTrace(0);
  } catch (e) { showError(e.message); }
  finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

function prepareAnalysis() {
  const src = state.srcCanvas; if (!src) return;
  const R = state.trace.res, pad = 0.04;
  const s = Math.min(1, R / Math.max(src.width, src.height)) ;
  // add a small transparent/edge-colour margin so shapes touching the border still get a closed outline
  const w0 = Math.round(src.width * s), h0 = Math.round(src.height * s), m = Math.round(Math.max(w0, h0) * pad);
  const c = document.createElement('canvas'); c.width = w0 + 2 * m; c.height = h0 + 2 * m;
  const g = c.getContext('2d', { willReadFrequently: true });
  // replicate edge pixel colours into the margin (keeps background detection working for opaque photos)
  g.imageSmoothingEnabled = true;
  g.drawImage(src, 0, 0, src.width, 1, m, 0, w0, m);
  g.drawImage(src, 0, src.height - 1, src.width, 1, m, h0 + m, w0, m);
  g.drawImage(src, 0, 0, 1, src.height, 0, m, m, h0);
  g.drawImage(src, src.width - 1, 0, 1, src.height, w0 + m, m, m, h0);
  g.drawImage(src, 0, 0, 1, 1, 0, 0, m, m); g.drawImage(src, src.width - 1, 0, 1, 1, w0 + m, 0, m, m);
  g.drawImage(src, 0, src.height - 1, 1, 1, 0, h0 + m, m, m); g.drawImage(src, src.width - 1, src.height - 1, 1, 1, w0 + m, h0 + m, m, m);
  g.drawImage(src, m, m, w0, h0);
  const id = g.getImageData(0, 0, c.width, c.height);
  state.img = { data: id.data, width: c.width, height: c.height, canvas: c };
  const N = c.width * c.height;
  if (!state.edits || state.edits.patAdd.length !== N) state.edits = { patAdd: new Uint8Array(N), patErase: new Uint8Array(N), silAdd: new Uint8Array(N), silErase: new Uint8Array(N) };
  const tc = $('#traceCanvas'); tc.width = c.width; tc.height = c.height;
}

// ------------------------------------------------------------------ tracing
let traceTimer = null;
function scheduleTrace(delay = 220) {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(doTrace, delay);
}
function traceOptions() {
  const t = state.trace, p = state.params;
  return { removeBg: t.removeBg, bgTol: t.bgTol, threshold: t.threshold, noise: t.noise, smooth: t.smooth, edgeExcludeMm: t.edge, invertInk: t.invertInk, lineWmm: p.lineW, widthMm: p.widthMm, heightMm: p.heightMm, aspectLock: state.aspectLock };
}
function doTrace() {
  if (!state.img) return;
  const st = $('#traceStatus');
  try {
    const t0 = performance.now();
    const r = window.CFTrace.trace(state.img, traceOptions(), state.edits);
    state.traceRes = r;
    drawTrace();
    if (!r.ok) {
      st.innerHTML = `<span class="bad">${r.error}</span>`;
      setStep('trace', false); updateGenButtons(); return;
    }
    if (state.aspectLock) { state.params.heightMm = round1(r.sizeMm[1]); state.params.widthMm = state.params.widthMm; syncParamInputs(); }
    const ms = Math.round(performance.now() - t0);
    st.innerHTML = `外形: <b>検出OK</b>（${r.sizeMm[0].toFixed(1)} × ${r.sizeMm[1].toFixed(1)} mm） / 模様: <b>${r.pattern.length}</b> 輪郭` +
      (r.stats.removedNoise ? ` / ノイズ除去 ${r.stats.removedNoise}` : '') + (r.hasAlpha ? ' / 透過画像' : '') + ` <span class="muted">(${ms}ms)</span>` +
      (r.pattern.length === 0 ? '<br><span class="bad">内部模様が見つかりません。しきい値を上げるか「模様＋」で描いてください。</span>' : '') +
      '<br><span class="muted">結果を確認してから「3D生成」を押してください。</span>';
    setStep('trace'); setStep('design');
    markDirty();
    updateGenButtons();
  } catch (e) {
    console.error(e);
    st.innerHTML = `<span class="bad">解析エラー: ${e.message}</span>`;
    state.traceRes = null; updateGenButtons();
  }
}
function drawTrace() {
  const c = $('#traceCanvas'), g = c.getContext('2d'), r = state.traceRes, img = state.img;
  if (!img) return;
  const view = $('#traceView .on')?.dataset.v || 'result';
  g.clearRect(0, 0, c.width, c.height);
  if (view === 'source' || !r) { g.drawImage(img.canvas, 0, 0); return; }
  g.globalAlpha = 0.28; g.drawImage(img.canvas, 0, 0); g.globalAlpha = 1;
  const w = img.width, h = img.height;
  const ov = g.createImageData(w, h), od = ov.data;
  for (let i = 0; i < w * h; i++) {
    if (r.ink[i]) { od[4 * i] = 95; od[4 * i + 1] = 205; od[4 * i + 2] = 195; od[4 * i + 3] = 230; }
    else if (r.sil[i]) { od[4 * i] = 214; od[4 * i + 1] = 168; od[4 * i + 2] = 92; od[4 * i + 3] = 34; }
  }
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(ov, 0, 0);
  g.drawImage(tmp, 0, 0);
  // outline
  g.lineWidth = Math.max(1.5, w / 300); g.strokeStyle = '#f0c97f'; g.lineJoin = 'round';
  for (const L of r.outlinePx || []) {
    g.beginPath(); L.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.stroke();
  }
}

// ------------------------------------------------------------------ manual edit
function setupEditing() {
  const c = $('#traceCanvas'), wrap = $('#traceWrap');
  let drawing = false, last = null;
  $('#tools').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tool]'); if (!b) return;
    state.tool = b.dataset.tool;
    $$('#tools button[data-tool]').forEach((x) => x.classList.toggle('on', x === b));
    wrap.classList.toggle('editing', state.tool !== 'none');
  });
  function pos(e) {
    const rc = c.getBoundingClientRect();
    return [(e.clientX - rc.left) / rc.width * c.width, (e.clientY - rc.top) / rc.height * c.height];
  }
  function paint(p) {
    const ed = state.edits, w = state.img.width, h = state.img.height;
    const rpx = (+$('#brush').value) * (w / 600) / 2;
    const map = { patAdd: ['patAdd', 'patErase'], patErase: ['patErase', 'patAdd'], silAdd: ['silAdd', 'silErase'], silErase: ['silErase', 'silAdd'] }[state.tool];
    const on = ed[map[0]], off = ed[map[1]];
    const pts = last ? Math.max(1, Math.ceil(Math.hypot(p[0] - last[0], p[1] - last[1]) / Math.max(1, rpx / 2))) : 1;
    for (let s = 0; s < pts; s++) {
      const t = pts === 1 ? 1 : (s + 1) / pts;
      const cx = last ? last[0] + (p[0] - last[0]) * t : p[0], cy = last ? last[1] + (p[1] - last[1]) * t : p[1];
      for (let y = Math.max(0, Math.floor(cy - rpx)); y <= Math.min(h - 1, Math.ceil(cy + rpx)); y++)
        for (let x = Math.max(0, Math.floor(cx - rpx)); x <= Math.min(w - 1, Math.ceil(cx + rpx)); x++)
          if ((x - cx) ** 2 + (y - cy) ** 2 <= rpx * rpx) { on[y * w + x] = 1; off[y * w + x] = 0; }
    }
    // live feedback
    const g = c.getContext('2d');
    g.fillStyle = state.tool.endsWith('Erase') ? 'rgba(255,122,107,.6)' : (state.tool.startsWith('pat') ? 'rgba(95,205,195,.85)' : 'rgba(240,201,127,.5)');
    g.beginPath(); g.arc(p[0], p[1], rpx, 0, Math.PI * 2); g.fill();
    last = p;
  }
  c.addEventListener('pointerdown', (e) => {
    if (state.tool === 'none' || !state.img) return;
    e.preventDefault(); c.setPointerCapture(e.pointerId);
    const keys = state.tool.startsWith('pat') ? ['patAdd', 'patErase'] : ['silAdd', 'silErase'];
    state.undo.push(Object.fromEntries(keys.map((k) => [k, state.edits[k].slice()])));
    if (state.undo.length > 12) state.undo.shift();
    drawing = true; last = null; paint(pos(e));
  });
  c.addEventListener('pointermove', (e) => { if (drawing) { e.preventDefault(); paint(pos(e)); } });
  const end = () => { if (!drawing) return; drawing = false; last = null; scheduleTrace(10); };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  $('#undoBtn').addEventListener('click', () => { const u = state.undo.pop(); if (!u) return; Object.assign(state.edits, u); scheduleTrace(0); });
  $('#clearEdits').addEventListener('click', () => { if (!state.edits) return; for (const k in state.edits) state.edits[k].fill(0); state.undo = []; scheduleTrace(0); });
  $('#traceView').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    $$('#traceView button').forEach((x) => x.classList.toggle('on', x === b)); drawTrace();
  });
}

// ------------------------------------------------------------------ trace params UI
function setupTraceParams() {
  const map = { t_bgTol: 'bgTol', t_threshold: 'threshold', t_noise: 'noise', t_smooth: 'smooth', t_edge: 'edge' };
  for (const [id, k] of Object.entries(map)) {
    const el = $('#' + id), out = el.parentElement.querySelector('output');
    el.value = state.trace[k]; out.textContent = el.value;
    el.addEventListener('input', () => { state.trace[k] = +el.value; out.textContent = el.value; saveSettings(); scheduleTrace(); });
  }
  const rb = $('#t_removeBg'); rb.checked = state.trace.removeBg; rb.addEventListener('change', () => { state.trace.removeBg = rb.checked; saveSettings(); scheduleTrace(0); });
  const ii = $('#t_invertInk'); ii.checked = state.trace.invertInk; ii.addEventListener('change', () => { state.trace.invertInk = ii.checked; saveSettings(); scheduleTrace(0); });
  const rs = $('#t_res'); rs.value = String(state.trace.res); rs.addEventListener('change', () => {
    state.trace.res = +rs.value; saveSettings(); state.edits = null; state.undo = []; prepareAnalysis(); scheduleTrace(0);
  });
}

// ------------------------------------------------------------------ design params UI
const round1 = (v) => Math.round(v * 10) / 10;
function buildParamGrid() {
  const g = $('#paramGrid');
  g.innerHTML = PARAM_DEFS.map((d) => `<div class="prow${d.sec ? ' sec' : ''}"><label for="p_${d.k}">${d.label}</label><input id="p_${d.k}" type="number" inputmode="decimal" min="${d.min}" max="${d.max}" step="${d.step}"><span class="u">mm</span></div>`).join('');
  for (const d of PARAM_DEFS) {
    const el = $('#p_' + d.k);
    el.addEventListener('change', () => {
      let v = parseFloat(el.value);
      if (!isFinite(v)) v = state.params[d.k];
      v = Math.min(d.max, Math.max(d.min, v));
      state.params[d.k] = v; el.value = v;
      saveSettings();
      if (d.k === 'widthMm' || d.k === 'heightMm' || d.k === 'lineW') scheduleTrace(0); else markDirty();
    });
  }
  const al = $('#aspectLock'); al.checked = state.aspectLock;
  al.addEventListener('change', () => { state.aspectLock = al.checked; saveSettings(); syncParamInputs(); scheduleTrace(0); });
  const hs = $('#handleStyle'); hs.value = state.handleStyle; hs.addEventListener('change', () => { state.handleStyle = hs.value; saveSettings(); markDirty(); });
  const ip = $('#invertPattern'); ip.checked = state.invertPattern; ip.addEventListener('change', () => { state.invertPattern = ip.checked; saveSettings(); markDirty(); });
  $('#resetParams').addEventListener('click', () => {
    for (const d of PARAM_DEFS) state.params[d.k] = d.v;
    state.aspectLock = true; state.handleStyle = 'dome'; state.invertPattern = false;
    al.checked = true; hs.value = 'dome'; ip.checked = false;
    saveSettings(); syncParamInputs(); scheduleTrace(0);
  });
  syncParamInputs();
}
function syncParamInputs() {
  for (const d of PARAM_DEFS) { const el = $('#p_' + d.k); if (el && document.activeElement !== el) el.value = round1(state.params[d.k] * 100) / 100 === state.params[d.k] ? state.params[d.k] : round1(state.params[d.k]); }
  const hl = $('label[for="p_heightMm"]'), wl = $('label[for="p_widthMm"]');
  $('#p_heightMm').disabled = state.aspectLock;
  wl.textContent = state.aspectLock ? 'クッキー最大幅' : 'クッキー幅（横）';
  hl.textContent = state.aspectLock ? '縦（自動）' : 'クッキー高さ（縦）';
}
function paramsKey() { return JSON.stringify([state.params, state.handleStyle, state.invertPattern, state.traceRes && state.traceRes.outline.length, state.traceRes && state.traceRes.pattern.length, state.traceStamp]); }
function markDirty() {
  state.traceStamp = (state.traceStamp || 0) + 0; // trace changes are tracked via doTrace
  $('#dirtyNote').hidden = !state.result;
  if (state.result) setStep('preview', false);
}
function updateGenButtons() {
  const ok = !!(state.traceRes && state.traceRes.ok) && !state.generating;
  $('#genBtn').disabled = !ok; $('#genBtnLeft').disabled = !ok;
}

// ------------------------------------------------------------------ generation
async function generate() {
  if (state.generating) return;
  const r = state.traceRes;
  if (!r || !r.ok) { showError('先に画像を読み込み、輪郭を抽出してください。'); return; }
  state.generating = true; updateGenButtons();
  $$('#genBtn,#genBtnLeft').forEach((b) => b.classList.add('busy'));
  const pr = $('#progress'); pr.hidden = false; setProgress(1, '準備中');
  const params = { ...state.params, handleStyle: state.handleStyle, invert: state.invertPattern, siTime: isMobile ? 2500 : 5000 };
  try {
    const res = await runBuild({ outline: r.outline, pattern: r.pattern, params }, setProgress);
    setProgress(100, 'プレビューを作成中');
    await new Promise((rs) => setTimeout(rs, 16));
    disposeResult();
    state.result = res;
    showResult();
    $('#dirtyNote').hidden = true;
    setStep('preview');
    $$('#dlCutter,#dlStamp,#dlZip').forEach((b) => (b.disabled = false));
  } catch (e) {
    console.error(e);
    showError('生成に失敗しました: ' + e.message + '\nパラメーターを見直して再度お試しください。');
  } finally {
    state.generating = false; pr.hidden = true;
    $$('#genBtn,#genBtnLeft').forEach((b) => b.classList.remove('busy'));
    updateGenButtons();
  }
}
function setProgress(p, label) { $('#pBar').style.width = Math.max(2, Math.min(100, p)) + '%'; $('#pLabel').textContent = label + '…'; }

// ------------------------------------------------------------------ three.js
let renderer, scene, camera, controls, partGroup, dimBox = null, needsRender = true;
const mats = {};
function initThree() {
  const vp = $('#viewport');
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 2 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  vp.prepend(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 0.5, 3000);
  camera.position.set(110, 120, 150);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.52; // keep camera above the build plate
   controls.dampingFactor = 0.12;
  controls.addEventListener('change', () => (needsRender = true));
  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x2a221c, 1.15));
  const key = new THREE.DirectionalLight(0xffffff, 2.0); key.position.set(80, 160, 90); scene.add(key);
  const rim = new THREE.DirectionalLight(0xffd9a0, 0.7); rim.position.set(-120, 60, -100); scene.add(rim);
  // build plate grid
  const grid = new THREE.GridHelper(256, 32, 0x4a4036, 0x2c2621); grid.position.y = -0.01; scene.add(grid);
  partGroup = new THREE.Group(); scene.add(partGroup);
  mats.cutter = new THREE.MeshStandardMaterial({ color: 0xd6a85c, roughness: 0.45, metalness: 0.08 });
  mats.stamp = new THREE.MeshStandardMaterial({ color: 0xece5d8, roughness: 0.55, metalness: 0.02 });
  mats.cookie = new THREE.MeshStandardMaterial({ color: 0xd9a05a, roughness: 0.92, metalness: 0 });
  mats.bad = new THREE.MeshStandardMaterial({ color: 0xff6b5b, roughness: 0.5 });
  const ro = new ResizeObserver(resize); ro.observe(vp); resize();
  (function loop() { requestAnimationFrame(loop); if (controls.update() || needsRender) { renderer.render(scene, camera); needsRender = false; } })();
}
function resize() {
  const vp = $('#viewport'), w = vp.clientWidth, h = vp.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); needsRender = true;
}
function meshFrom(m, mat) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  const ng = g.toNonIndexed(); g.dispose(); ng.computeVertexNormals(); // flat shading for crisp edges
  const mesh = new THREE.Mesh(ng, mat);
  return mesh;
}
// geometry is z-up (mm); scene is y-up: rotate -90° about X
function zUp(obj) { const g = new THREE.Group(); obj.rotation.x = -Math.PI / 2; g.add(obj); return g; }
function disposeResult() {
  partGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  partGroup.clear();
  if (dimBox) { scene.remove(dimBox); dimBox.geometry.dispose(); dimBox = null; }
  state.result = null;
}
function showResult() {
  $('#vpEmpty').hidden = true;
  renderMode();
  renderReport();
  setView($('#viewSeg .on')?.dataset.view || 'iso');
}
function renderMode() {
  const res = state.result; if (!res) return;
  partGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  partGroup.clear();
  const rep = res.report, mode = state.mode, H = rep.cutterH;
  const okI = rep.interference.ok;
  const note = $('#modeNote');
  if (mode === 'cutter') {
    partGroup.add(zUp(meshFrom(res.cutterPrint, mats.cutter))); note.textContent = '造形向き（フランジ面が下）';
  } else if (mode === 'stamp') {
    partGroup.add(zUp(meshFrom(res.stampPrint, mats.stamp))); note.textContent = '造形向き（持ち手が下・模様が上）';
  } else if (mode === 'assembled' || mode === 'exploded') {
    partGroup.add(zUp(meshFrom(res.cutter, okI ? mats.cutter : mats.bad)));
    const s = meshFrom(res.stamp, okI ? mats.stamp : mats.bad);
    const lift = mode === 'exploded' ? H + 18 : (rep.cookieT || 6) + state.params.patternH;
    const sg = zUp(s); sg.position.y = lift; partGroup.add(sg); // lift along scene up (y), not mesh z
    note.textContent = mode === 'exploded' ? '使用向き・分解表示' : '使用向き（生地に押した状態）' + (okI ? ' / 干渉なし' : ' / ⚠ 干渉の可能性');
  } else if (mode === 'cookie') {
    partGroup.add(zUp(meshFrom(res.cookie, mats.cookie))); note.textContent = '生地に模様を押したイメージ（厚さ6mm）';
  }
  updateDims();
  needsRender = true;
}
function updateDims() {
  if (dimBox) { scene.remove(dimBox); dimBox.geometry.dispose(); dimBox = null; }
  const el = $('#dims');
  if (!state.result) { el.innerHTML = ''; return; }
  const box = new THREE.Box3().setFromObject(partGroup);
  const sz = box.getSize(new THREE.Vector3());
  const show = $('#showDims').checked;
  if (show) { dimBox = new THREE.Box3Helper(box, 0x5fcdc3); dimBox.material.transparent = true; dimBox.material.opacity = 0.55; scene.add(dimBox); }
  // scene y-up: x = width, z = depth, y = height
  const rep = state.result.report;
  el.innerHTML = show ? `幅 <b>${sz.x.toFixed(1)}</b> × 奥行 <b>${sz.z.toFixed(1)}</b> × 高さ <b>${sz.y.toFixed(1)}</b> mm<br>クッキー外形 ${rep.cookieSize[0].toFixed(1)} × ${rep.cookieSize[1].toFixed(1)} mm` : '';
  needsRender = true;
}
function setView(v) {
  const box = new THREE.Box3().setFromObject(partGroup);
  const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const r = box.isEmpty() ? 60 : box.getSize(new THREE.Vector3()).length() * 0.5;
  const d = r / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.15;
  const dirs = { front: [0, 0.08, 1], top: [0, 1, 0.0001], side: [1, 0.08, 0], iso: [0.75, 0.85, 1] };
  const dir = new THREE.Vector3(...dirs[v]).normalize();
  camera.position.copy(c).addScaledVector(dir, d);
  camera.up.set(0, 1, 0);
  controls.target.copy(c); controls.update(); needsRender = true;
  $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
}

// ------------------------------------------------------------------ report
function renderReport() {
  const rep = state.result.report, c = rep.cutterCheck, s = rep.stampCheck;
  const yes = (b) => (b ? '<span class="okc">✓</span>' : '<span class="ngc">✗</span>');
  const rows = [
    ['閉じたメッシュ', c.closed, s.closed],
    ['非多様体エッジなし', c.nonManifoldEdges === 0, s.nonManifoldEdges === 0],
    ['法線方向（外向き・整合）', c.normalsOutward && !c.badOrientedEdges, s.normalsOutward && !s.badOrientedEdges],
    ['自己交差なし', c.selfIntersections === 0, s.selfIntersections === 0, c.selfIntersectChecked && s.selfIntersectChecked ? '' : '（時間制限で一部のみ検査）'],
    ['重複面なし', c.duplicateFaces === 0, s.duplicateFaces === 0],
    ['浮遊パーツなし', c.components === 1, s.components === 1],
    ['造形面が平坦', c.baseArea > 1, s.baseArea > 1],
  ];
  const fmt = (v) => v.size.map((x) => x.toFixed(1)).join(' × ');
  $('#checkSummary').classList.remove('muted');
  $('#checkSummary').innerHTML = `<table class="ctable"><tr><th>項目</th><th class="c">CUTTER</th><th class="c">STAMP</th></tr>` +
    rows.map((r) => `<tr><td>${r[0]}${r[3] ? `<span class="muted">${r[3]}</span>` : ''}</td><td class="c">${yes(r[1])}</td><td class="c">${yes(r[2])}</td></tr>`).join('') +
    `<tr><td>実寸 (mm)</td><td class="c">${fmt(c)}</td><td class="c">${fmt(s)}</td></tr>` +
    `<tr><td>底面の接地面積</td><td class="c">${c.baseArea.toFixed(0)} mm²</td><td class="c">${s.baseArea.toFixed(0)} mm²</td></tr>` +
    `<tr><td>三角形数</td><td class="c">${c.triangles.toLocaleString()}</td><td class="c">${s.triangles.toLocaleString()}</td></tr></table>` +
    `<div class="chips"><span class="chip">干渉チェック: ${rep.interference.ok ? '<span class="okc">干渉なし</span>' : '<span class="ngc">要確認</span>'}</span>` +
    `<span class="chip">最小クリアランス ${rep.interference.minClearance.toFixed(2)} mm</span>` +
    `<span class="chip">模様 ${rep.patternLoops} 輪郭 / ${rep.patternArea.toFixed(0)} mm²</span>` +
    `<span class="chip">ノズル 0.4mm 前提</span></div>`;
  const wl = $('#warnList');
  wl.innerHTML = rep.warnings.map((w) => `<div>⚠ ${esc(w)}</div>`).join('') + rep.info.map((w) => `<div class="info">${esc(w)}</div>`).join('') +
    (rep.warnings.length ? '' : '<div class="info">✓ 重大な問題は見つかりませんでした。</div>');
  if (s.baseArea < 300 && state.handleStyle === 'dome') wl.innerHTML += '<div class="info">STAMPの接地面が小さめです。Bambu Studioでブリムを付けると安定します。</div>';
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------------ download
function download(name, bytes, type) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setStep('export');
}
function setupDownloads() {
  $('#dlCutter').addEventListener('click', () => state.result && download('cutter.stl', window.CFExport.toSTL(state.result.cutterPrint, 'cutter'), 'model/stl'));
  $('#dlStamp').addEventListener('click', () => state.result && download('stamp.stl', window.CFExport.toSTL(state.result.stampPrint, 'stamp'), 'model/stl'));
  $('#dlZip').addEventListener('click', () => {
    if (!state.result) return;
    const z = window.CFExport.zip([
      { name: 'cutter.stl', data: window.CFExport.toSTL(state.result.cutterPrint, 'cutter') },
      { name: 'stamp.stl', data: window.CFExport.toSTL(state.result.stampPrint, 'stamp') },
    ]);
    download('cookie-forge.zip', z, 'application/zip');
  });
}

// ------------------------------------------------------------------ misc UI
function showError(msg) { window.cfFatal ? window.cfFatal(msg) : alert(msg); }
function setupMisc() {
  const fi = $('#fileInput'), drop = $('#drop');
  fi.addEventListener('change', () => { loadFile(fi.files[0]); fi.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));
  $('#genBtn').addEventListener('click', generate);
  $('#genBtnLeft').addEventListener('click', generate);
  $('#cancelBtn').addEventListener('click', cancelBuild);
  $('#modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.mode = b.dataset.m; $$('#modeSeg button').forEach((x) => x.classList.toggle('on', x === b));
    renderMode(); setView($('#viewSeg .on')?.dataset.view || 'iso');
  });
  $('#viewSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setView(b.dataset.view); });
  $('#showDims').addEventListener('change', updateDims);
  // iOS: release memory when backgrounded
  document.addEventListener('visibilitychange', () => { if (document.hidden && !state.generating && worker && workerOk) { /* keep worker; nothing heavy retained */ } });
}

// ------------------------------------------------------------------ boot
async function boot() {
  addDiag('JavaScript 起動', true, 'ES Modules OK');
  addDiag('Three.js 読み込み', !!THREE.WebGLRenderer, 'r' + THREE.REVISION);
  addDiag('Clipper（輪郭オフセット）', !!window.ClipperLib);
  addDiag('earcut（三角形分割）', typeof window.earcut === 'function');
  addDiag('形状エンジン / 画像解析', !!window.CFGeometry && !!window.CFTrace && !!window.CFExport);
  let st = true; try { localStorage.setItem('cf.t', '1'); localStorage.removeItem('cf.t'); } catch (e) { st = false; }
  addDiag('設定のローカル保存', st, st ? '' : 'プライベートモード等で保存不可');
  const libsOk = !!(window.ClipperLib && window.earcut && window.CFGeometry && window.CFTrace && window.CFExport);
  loadSettings();
  buildSamples(); setupTraceParams(); buildParamGrid(); setupEditing(); setupDownloads(); setupMisc();
  let gl = true;
  try { initThree(); } catch (e) { gl = false; console.error(e); }
  addDiag('WebGL 3Dプレビュー', gl, gl ? '' : 'この端末では3D表示できません（STL出力は可能）');
  const wk = await startWorker();
  addDiag('バックグラウンド処理（Worker）', wk, wk ? '生成中も画面が固まりません' : 'メインスレッドで代替処理します');
  setStep('image', false);
  if (!libsOk) { setBoot(false, 'ライブラリ読み込み失敗'); showError('必要なライブラリの読み込みに失敗しました。再読み込みしてください。'); return; }
  setBoot(true, '準備完了');
  window.CF_READY = true;
}
boot().catch((e) => { setBoot(false, '起動エラー'); showError('起動エラー: ' + e.message); });

// test hooks (used by automated tests; harmless for users)
window.CF_TEST = { state, loadFile, generate, doTrace, setMode: (m) => $(`#modeSeg button[data-m="${m}"]`).click() };
