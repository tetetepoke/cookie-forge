/* COOKIE FORGE - image tracing (pure functions on RGBA buffers; browser & Node) */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- helpers
  function lum(d, i) { return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; }

  /** BFS flood from all border pixels over cells where pass(i) is true. returns Uint8Array mark */
  function floodFromBorder(w, h, pass) {
    var mark = new Uint8Array(w * h), q = new Int32Array(w * h), qh = 0, qt = 0;
    function push(i) { if (!mark[i] && pass(i)) { mark[i] = 1; q[qt++] = i; } }
    for (var x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (var y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (qh < qt) {
      var i = q[qh++], cx = i % w, cy = (i / w) | 0;
      if (cx > 0) push(i - 1); if (cx < w - 1) push(i + 1); if (cy > 0) push(i - w); if (cy < h - 1) push(i + w);
    }
    return mark;
  }

  /** connected components (4-neighbour). returns {labels, sizes} */
  function components(m, w, h) {
    var lab = new Int32Array(w * h), sizes = [0], q = new Int32Array(w * h), n = 0;
    for (var s = 0; s < w * h; s++) {
      if (!m[s] || lab[s]) continue;
      n++; var qh = 0, qt = 0; q[qt++] = s; lab[s] = n; var cnt = 0;
      while (qh < qt) {
        var i = q[qh++]; cnt++; var cx = i % w;
        if (cx > 0 && m[i - 1] && !lab[i - 1]) { lab[i - 1] = n; q[qt++] = i - 1; }
        if (cx < w - 1 && m[i + 1] && !lab[i + 1]) { lab[i + 1] = n; q[qt++] = i + 1; }
        if (i >= w && m[i - w] && !lab[i - w]) { lab[i - w] = n; q[qt++] = i - w; }
        if (i < w * (h - 1) && m[i + w] && !lab[i + w]) { lab[i + w] = n; q[qt++] = i + w; }
      }
      sizes.push(cnt);
    }
    return { labels: lab, sizes: sizes };
  }

  /** exact Euclidean distance transform (Felzenszwalb) to nearest pixel where m==1. returns Float32Array of distances */
  function edt(m, w, h) {
    var INF = 1e20, f = new Float32Array(Math.max(w, h)), d = new Float32Array(Math.max(w, h)), v = new Int32Array(Math.max(w, h)), z = new Float32Array(Math.max(w, h) + 1);
    var g = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) g[i] = m[i] ? 0 : INF;
    function dt1(n) {
      var k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
      for (var q = 1; q < n; q++) {
        var s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
        k++; v[k] = q; z[k] = s; z[k + 1] = INF;
      }
      k = 0;
      for (q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
    }
    for (var x = 0; x < w; x++) { for (var y = 0; y < h; y++) f[y] = g[y * w + x]; dt1(h); for (y = 0; y < h; y++) g[y * w + x] = d[y]; }
    for (y = 0; y < h; y++) { for (x = 0; x < w; x++) f[x] = g[y * w + x]; dt1(w); for (x = 0; x < w; x++) g[y * w + x] = Math.sqrt(d[x]); }
    return g;
  }
  function dilate(m, w, h, r) { if (r <= 0) return m.slice(); var d = edt(m, w, h), o = new Uint8Array(w * h); for (var i = 0; i < w * h; i++) o[i] = d[i] <= r ? 1 : 0; return o; }
  function erode(m, w, h, r) { if (r <= 0) return m.slice(); var inv = new Uint8Array(w * h); for (var i = 0; i < w * h; i++) inv[i] = m[i] ? 0 : 1; var d = edt(inv, w, h), o = new Uint8Array(w * h); for (i = 0; i < w * h; i++) o[i] = d[i] > r ? 1 : 0; return o; }

  /** Zhang-Suen thinning */
  function skeleton(m, w, h) {
    var s = m.slice(), changed = true, del = [];
    for (var y = 0; y < h; y++) { s[y * w] = 0; s[y * w + w - 1] = 0; }
    for (var x = 0; x < w; x++) { s[x] = 0; s[(h - 1) * w + x] = 0; }
    var iter = 0;
    while (changed && iter++ < 200) {
      changed = false;
      for (var pass = 0; pass < 2; pass++) {
        del.length = 0;
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
          var i = y * w + x; if (!s[i]) continue;
          var p2 = s[i - w], p3 = s[i - w + 1], p4 = s[i + 1], p5 = s[i + w + 1], p6 = s[i + w], p7 = s[i + w - 1], p8 = s[i - 1], p9 = s[i - w - 1];
          var B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9; if (B < 2 || B > 6) continue;
          var A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (A !== 1) continue;
          if (pass === 0) { if (p2 * p4 * p6 || p4 * p6 * p8) continue; }
          else { if (p2 * p4 * p8 || p2 * p6 * p8) continue; }
          del.push(i);
        }
        if (del.length) changed = true;
        for (var k = 0; k < del.length; k++) s[del[k]] = 0;
      }
    }
    return s;
  }

  /** boundary loops (marching squares on pixel cracks, midpoints). fg on the left in image coords. */
  function contours(m, w, h) {
    // directed crack edges between pixel corners, fg on left when walking (image coords y down => we use consistent rule)
    var W1 = w + 1, next = new Map(), edges = [];
    function F(x, y) { return x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] ? 1 : 0; }
    function add(x0, y0, x1, y1) { var k = y0 * W1 + x0; var e = [x0, y0, x1, y1, false]; edges.push(e); var l = next.get(k); if (!l) next.set(k, [e]); else l.push(e); }
    for (var y = 0; y <= h; y++) for (var x = 0; x <= w; x++) {
      // horizontal crack between (x,y-1) above and (x,y) below, from corner (x,y) to (x+1,y)
      if (x < w) { var a = F(x, y - 1), b = F(x, y); if (a !== b) { if (b) add(x + 1, y, x, y); else add(x, y, x + 1, y); } }
      if (y < h) { var l = F(x - 1, y), r = F(x, y); if (l !== r) { if (r) add(x, y, x, y + 1); else add(x, y + 1, x, y); } }
    }
    var loops = [];
    for (var i = 0; i < edges.length; i++) {
      if (edges[i][4]) continue;
      var e = edges[i], pts = [], guard = 0;
      while (!e[4] && guard++ < 4e6) {
        e[4] = true;
        pts.push([(e[0] + e[2]) / 2, (e[1] + e[3]) / 2]);
        var cand = next.get(e[3] * W1 + e[2]);
        if (!cand) break;
        var nx = null;
        if (cand.length === 1) nx = cand[0];
        else { // saddle: prefer turning so that fg stays 8-connected (turn toward fg side)
          var dx = e[2] - e[0], dy = e[3] - e[1];
          for (var c = 0; c < cand.length; c++) { var ce = cand[c]; if (ce[4]) continue; var ex = ce[2] - ce[0], ey = ce[3] - ce[1]; if (dx * ey - dy * ex < 0) { nx = ce; break; } }
          if (!nx) for (c = 0; c < cand.length; c++) if (!cand[c][4]) { nx = cand[c]; break; }
        }
        if (!nx) break;
        e = nx;
      }
      if (pts.length >= 4) loops.push(pts);
    }
    return loops;
  }

  function smoothLoop(pts, iters) {
    var p = pts;
    for (var it = 0; it < iters; it++) {
      var n = p.length, q = new Array(n);
      for (var i = 0; i < n; i++) { var a = p[(i - 1 + n) % n], b = p[i], c = p[(i + 1) % n]; q[i] = [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4]; }
      p = q;
    }
    return p;
  }
  function rdp(pts, eps) { // closed loop simplification
    if (pts.length < 8) return pts;
    function sim(a, b, out) {
      var maxd = 0, idx = -1, A = pts[a], B = pts[b], dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy) || 1e-9;
      for (var i = a + 1; i < b; i++) { var d = Math.abs(dy * (pts[i][0] - A[0]) - dx * (pts[i][1] - A[1])) / L; if (d > maxd) { maxd = d; idx = i; } }
      if (maxd > eps && idx > 0) { sim(a, idx, out); out.push(pts[idx]); sim(idx, b, out); }
    }
    var half = pts.length >> 1, out = [pts[0]];
    sim(0, half, out); out.push(pts[half]); sim(half, pts.length - 1, out); out.push(pts[pts.length - 1]);
    return out;
  }
  function loopArea(p) { var a = 0; for (var i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return a / 2; }

  // ---------------------------------------------------------------- main
  /**
   * img: {data: RGBA Uint8ClampedArray, width, height}
   * opt: { removeBg, bgTol, threshold, noise(px²), smooth, edgeExcludeMm, lineWmm, widthMm, heightMm, aspectLock, invertInk }
   * edits: { patAdd, patErase, silAdd, silErase } Uint8Array masks (optional)
   */
  function trace(img, opt, edits) {
    var w = img.width, h = img.height, d = img.data, N = w * h, i;
    edits = edits || {};
    // alpha detection
    var transparent = 0;
    for (i = 0; i < N; i++) if (d[4 * i + 3] < 128) transparent++;
    var hasAlpha = transparent > N * 0.01;
    // background
    var bg;
    if (hasAlpha) {
      bg = new Uint8Array(N); for (i = 0; i < N; i++) bg[i] = d[4 * i + 3] < 128 ? 1 : 0;
    } else if (opt.removeBg !== false) {
      // estimate bg colour = median of border pixels
      var rs = [], gs = [], bs = [];
      for (var x = 0; x < w; x++) { [x, (h - 1) * w + x].forEach(function (k) { rs.push(d[4 * k]); gs.push(d[4 * k + 1]); bs.push(d[4 * k + 2]); }); }
      for (var y = 0; y < h; y++) { [y * w, y * w + w - 1].forEach(function (k) { rs.push(d[4 * k]); gs.push(d[4 * k + 1]); bs.push(d[4 * k + 2]); }); }
      function med(a) { a.sort(function (p, q) { return p - q; }); return a[a.length >> 1]; }
      var br = med(rs), bgc = med(gs), bb = med(bs), tol = opt.bgTol == null ? 40 : opt.bgTol, tol2 = tol * tol * 3;
      bg = floodFromBorder(w, h, function (k) { var dr = d[4 * k] - br, dg = d[4 * k + 1] - bgc, db = d[4 * k + 2] - bb; return dr * dr + dg * dg + db * db <= tol2; });
    } else {
      // no bg removal: whole image is the cookie, except near-white border region
      bg = new Uint8Array(N);
    }
    var sil = new Uint8Array(N);
    for (i = 0; i < N; i++) sil[i] = bg[i] ? 0 : 1;
    // close small gaps (r=2px), fill holes, keep largest component
    sil = erode(dilate(sil, w, h, 2), w, h, 2);
    if (edits.silAdd) for (i = 0; i < N; i++) if (edits.silAdd[i]) sil[i] = 1;
    if (edits.silErase) for (i = 0; i < N; i++) if (edits.silErase[i]) sil[i] = 0;
    var outside = floodFromBorder(w, h, function (k) { return !sil[k]; });
    for (i = 0; i < N; i++) sil[i] = outside[i] ? 0 : 1;
    var cc = components(sil, w, h), best = 0, bestN = 0;
    for (i = 1; i < cc.sizes.length; i++) if (cc.sizes[i] > bestN) { bestN = cc.sizes[i]; best = i; }
    var removedIslands = cc.sizes.length - 2;
    for (i = 0; i < N; i++) sil[i] = cc.labels[i] === best && best ? 1 : 0;
    if (!bestN) return { ok: false, error: '外形を検出できませんでした。背景除去の許容差やしきい値を調整するか、外形を手動で描いてください。', width: w, height: h, sil: sil, ink: new Uint8Array(N) };

    // bounding box -> scale
    var x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (i = 0; i < N; i++) if (sil[i]) { var px = i % w, py = (i / w) | 0; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
    var bw = x1 - x0 + 1, bh = y1 - y0 + 1, sx, sy;
    var W = opt.widthMm || 70;
    if (opt.aspectLock !== false) { var s = W / Math.max(bw, bh); sx = sy = s; }
    else { sx = W / bw; sy = (opt.heightMm || W) / bh; }
    var mmPerPx = Math.min(sx, sy);

    // ink (pattern) mask
    var thr = opt.threshold == null ? 110 : opt.threshold;
    var ink = new Uint8Array(N);
    var edgePx = (opt.edgeExcludeMm == null ? 1.5 : opt.edgeExcludeMm) / mmPerPx;
    var core = erode(sil, w, h, edgePx);
    for (i = 0; i < N; i++) {
      if (!core[i] || d[4 * i + 3] < 128) continue;
      var dark = lum(d, 4 * i) < thr;
      ink[i] = (opt.invertInk ? !dark : dark) ? 1 : 0;
    }
    // noise removal: drop small ink specks
    var noisePx = (opt.noise == null ? 1.0 : opt.noise) / (mmPerPx * mmPerPx); // opt.noise in mm²
    var ic = components(ink, w, h), removedNoise = 0;
    for (i = 0; i < N; i++) if (ink[i] && ic.sizes[ic.labels[i]] < noisePx) { ink[i] = 0; }
    for (i = 1; i < ic.sizes.length; i++) if (ic.sizes[i] < noisePx) removedNoise++;
    if (edits.patAdd) for (i = 0; i < N; i++) if (edits.patAdd[i] && sil[i]) ink[i] = 1;
    if (edits.patErase) for (i = 0; i < N; i++) if (edits.patErase[i]) ink[i] = 0;
    // enforce minimum line width: skeleton dilated by lineW/2, OR original
    var r = (opt.lineWmm || 1) / 2 / mmPerPx;
    var inkW = ink;
    if (r > 0.5) {
      var sk = skeleton(ink, w, h), dk = dilate(sk, w, h, r);
      inkW = new Uint8Array(N); for (i = 0; i < N; i++) inkW[i] = (ink[i] || dk[i]) && sil[i] ? 1 : 0;
    }

    // contours -> mm (y up, centred on bbox centre)
    var cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2, sm = opt.smooth == null ? 2 : opt.smooth;
    function toMm(loops, minAreaPx) {
      var out = [];
      for (var k = 0; k < loops.length; k++) {
        var L = loops[k]; if (Math.abs(loopArea(L)) < minAreaPx) continue;
        L = rdp(smoothLoop(L, sm), 0.25);
        out.push(L.map(function (p) { return [(p[0] - cx) * sx, -(p[1] - cy) * sy]; }));
      }
      return out;
    }
    var silLoops = contours(sil, w, h), inkLoops = contours(inkW, w, h);
    var outline = toMm(silLoops, 20), pattern = toMm(inkLoops, 2);
    // keep only largest outline loop
    if (outline.length > 1) { outline.sort(function (a, b) { return Math.abs(loopArea(b)) - Math.abs(loopArea(a)); }); outline = [outline[0]]; }
    return {
      ok: true, width: w, height: h, sil: sil, ink: inkW, inkRaw: ink,
      outline: outline, pattern: pattern,
      outlinePx: silLoops, patternPx: inkLoops,
      sizeMm: [bw * sx, bh * sy], mmPerPx: mmPerPx, hasAlpha: hasAlpha,
      stats: { patternLoops: pattern.length, removedNoise: removedNoise, removedIslands: Math.max(0, removedIslands) }
    };
  }

  var API = { trace: trace, _internal: { contours: contours, skeleton: skeleton, edt: edt } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.CFTrace = API;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
