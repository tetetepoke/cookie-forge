/* COOKIE FORGE - geometry core
 * Builds watertight, manifold meshes for CUTTER / STAMP / COOKIE preview
 * from 2D outlines (mm). Works in browser main thread, Web Worker and Node.
 *
 * Design: every part is a "column solid" — for each (x,y) the solid occupies
 * one z-interval. Boundaries are made of nested offset curves that never
 * cross, so walls and horizontal faces share exactly the same integer
 * vertices (no T-junctions) and the result is closed & 2-manifold by
 * construction. Validation re-checks this independently.
 */
(function (root) {
  'use strict';
  var CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../vendor/clipper.js') : null);
  var earcut = root.earcut || (typeof require !== 'undefined' ? require('../vendor/earcut.min.js') : null);

  var S = 1000;            // clipper units per mm (1 unit = 1 µm)
  var ARC_TOL = 15;        // 0.015 mm
  var TINY_AREA = 0.02 * S * S; // drop loops smaller than 0.02 mm²

  // ---------------------------------------------------------------- 2D utils
  function area(path) { // signed, clipper units²
    var a = 0, n = path.length;
    for (var i = 0, j = n - 1; i < n; j = i++) a += (path[j].X + path[i].X) * (path[j].Y - path[i].Y);
    return -a / 2;
  }
  function pointInPath(px, py, path) {
    var inside = false, n = path.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = path[i].X, yi = path[i].Y, xj = path[j].X, yj = path[j].Y;
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function mmToPaths(loops) {
    var out = [];
    for (var i = 0; i < loops.length; i++) {
      var l = loops[i], p = [];
      for (var k = 0; k < l.length; k++) p.push({ X: Math.round(l[k][0] * S), Y: Math.round(l[k][1] * S) });
      if (p.length >= 3) out.push(p);
    }
    return out;
  }

  /** Canonical region: {outers:[path], holes:[path]} — outers CCW (area>0), holes CW. */
  function canon(paths, fill) {
    var c = new CL.Clipper();
    c.StrictlySimple = true;
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    var tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctUnion, tree, fill || CL.PolyFillType.pftNonZero, fill || CL.PolyFillType.pftNonZero);
    var res = { outers: [], holes: [] };
    (function walk(node) {
      var ch = node.Childs();
      for (var i = 0; i < ch.length; i++) {
        var n = ch[i], p = CL.Clipper.CleanPolygon(n.Contour(), 1.5);
        if (p.length >= 3 && Math.abs(area(p)) > TINY_AREA) {
          var a = area(p);
          if (n.IsHole()) { if (a > 0) p.reverse(); res.holes.push(p); }
          else { if (a < 0) p.reverse(); res.outers.push(p); }
        }
        walk(n);
      }
    })(tree);
    return res;
  }
  function regionPaths(r) { return r.outers.concat(r.holes); }
  function isEmpty(r) { return !r || r.outers.length === 0; }
  function regionArea(r) { var a = 0; for (var i = 0; i < r.outers.length; i++) a += area(r.outers[i]); for (i = 0; i < r.holes.length; i++) a += area(r.holes[i]); return a / (S * S); }

  function offset(r, deltaMm) {
    if (isEmpty(r)) return { outers: [], holes: [] };
    var co = new CL.ClipperOffset(2, ARC_TOL);
    co.AddPaths(regionPaths(r), CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    var sol = new CL.Paths();
    co.Execute(sol, deltaMm * S);
    return canon(sol);
  }
  function boolOp(a, b, type) {
    var c = new CL.Clipper();
    c.AddPaths(regionPaths(a), CL.PolyType.ptSubject, true);
    if (!isEmpty(b)) c.AddPaths(regionPaths(b), CL.PolyType.ptClip, true);
    var sol = new CL.Paths();
    c.Execute(type, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return canon(sol);
  }
  function intersect(a, b) { return boolOp(a, b, CL.ClipType.ctIntersection); }
  function difference(a, b) { return boolOp(a, b, CL.ClipType.ctDifference); }
  function largestOuterOnly(r) {
    if (isEmpty(r)) return r;
    var best = r.outers[0], ba = area(best);
    for (var i = 1; i < r.outers.length; i++) { var a = area(r.outers[i]); if (a > ba) { ba = a; best = r.outers[i]; } }
    return { outers: [best], holes: [] };
  }
  function bounds(r) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ps = regionPaths(r);
    for (var i = 0; i < ps.length; i++) for (var k = 0; k < ps[i].length; k++) {
      var p = ps[i][k]; if (p.X < x0) x0 = p.X; if (p.X > x1) x1 = p.X; if (p.Y < y0) y0 = p.Y; if (p.Y > y1) y1 = p.Y;
    }
    return { x0: x0 / S, y0: y0 / S, x1: x1 / S, y1: y1 / S, w: (x1 - x0) / S, h: (y1 - y0) / S };
  }

  // ----------------------------------------------------------- mesh builder
  function MeshBuilder() { this.map = new Map(); this.pos = []; this.idx = []; }
  MeshBuilder.prototype.v = function (X, Y, z) {
    var zu = Math.round(z * 1000);
    var key = X + ',' + Y + ',' + zu;
    var i = this.map.get(key);
    if (i === undefined) { i = this.pos.length / 3; this.pos.push(X / S, Y / S, zu / 1000); this.map.set(key, i); }
    return i;
  };
  MeshBuilder.prototype.tri = function (a, b, c) { if (a !== b && b !== c && a !== c) this.idx.push(a, b, c); };
  /** Vertical wall along every loop of region r between z0<z1.
   *  solidInside=true: the solid lies on the region's interior side. */
  MeshBuilder.prototype.walls = function (r, z0, z1, solidInside) {
    if (!(z1 > z0 + 1e-6)) return;
    var ps = regionPaths(r);
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i], n = p.length;
      for (var k = 0; k < n; k++) {
        var a = p[k], b = p[(k + 1) % n];
        var a0 = this.v(a.X, a.Y, z0), b0 = this.v(b.X, b.Y, z0), b1 = this.v(b.X, b.Y, z1), a1 = this.v(a.X, a.Y, z1);
        // loops have region interior on the left; outward normal = right side
        if (solidInside) { this.tri(a0, b0, b1); this.tri(a0, b1, a1); }
        else { this.tri(a0, b1, b0); this.tri(a0, a1, b1); }
      }
    }
  };
  /** Horizontal face covering (outerSet \ innerSet) where innerSet ⊂ outerSet with disjoint boundaries.
   *  Pass inner=null for the full outer region. up=true => normal +z. */
  MeshBuilder.prototype.face = function (outer, inner, z, up) {
    var outs = outer.outers.slice(), holes = outer.holes.slice();
    if (inner) { outs = outs.concat(inner.holes); holes = holes.concat(inner.outers); }
    if (!outs.length) return;
    var groups = outs.map(function (o) { return { o: o, a: Math.abs(area(o)), h: [] }; });
    for (var i = 0; i < holes.length; i++) {
      var h = holes[i], best = null;
      for (var g = 0; g < groups.length; g++) {
        if ((!best || groups[g].a < best.a) && pointInPath(h[0].X, h[0].Y, groups[g].o)) best = groups[g];
      }
      if (best) best.h.push(h);
    }
    for (g = 0; g < groups.length; g++) {
      var G = groups[g], flat = [], holeIdx = [], verts = [];
      var loops = [G.o].concat(G.h);
      for (var l = 0; l < loops.length; l++) {
        if (l > 0) holeIdx.push(verts.length);
        for (var k = 0; k < loops[l].length; k++) { var p = loops[l][k]; flat.push(p.X, p.Y); verts.push(p); }
      }
      var t = earcut(flat, holeIdx.length ? holeIdx : null, 2);
      for (k = 0; k < t.length; k += 3) {
        var A = verts[t[k]], B = verts[t[k + 1]], C = verts[t[k + 2]];
        var cr = (B.X - A.X) * (C.Y - A.Y) - (B.Y - A.Y) * (C.X - A.X);
        if (cr === 0) continue;
        var ia = this.v(A.X, A.Y, z), ib = this.v(B.X, B.Y, z), ic = this.v(C.X, C.Y, z);
        if ((cr > 0) === up) this.tri(ia, ib, ic); else this.tri(ia, ic, ib);
      }
    }
  };
  MeshBuilder.prototype.result = function () {
    return { positions: new Float32Array(this.pos), indices: new Uint32Array(this.idx) };
  };

  // --------------------------------------------------------------- parts
  function buildCutter(C0, P, log) {
    var H = P.cutterH, ft = Math.min(P.flangeT, H - 1), Hb = H - ft;
    var N = 6, tip = Math.min(P.tipT, P.wallT), wall = P.wallT;
    var rings = [];
    for (var i = 0; i < N; i++) rings.push(offset(C0, tip + (wall - tip) * i / (N - 1)));
    var OF = offset(C0, wall + P.flangeW);
    var m = new MeshBuilder();
    var bot = [];
    for (i = 0; i < N; i++) bot.push(Hb * i / N);
    // walls
    m.walls(C0, 0, H, false);
    for (i = 0; i < N; i++) m.walls(rings[i], bot[i], i + 1 < N ? bot[i + 1] : Hb, true);
    m.walls(OF, Hb, H, true);
    // faces
    m.face(OF, C0, H, true);
    m.face(rings[0], C0, 0, false);
    for (i = 1; i < N; i++) m.face(rings[i], rings[i - 1], bot[i], false);
    m.face(OF, rings[N - 1], Hb, false);
    log && log('CUTTER: ' + m.idx.length / 3 + ' 三角形');
    return { mesh: m.result(), height: H, outer: OF };
  }

  function poleOfInaccessibility(B) {
    var lo = 0, hi = Math.max(bounds(B).w, bounds(B).h) / 2, best = B;
    for (var it = 0; it < 14; it++) {
      var mid = (lo + hi) / 2, r = offset(B, -mid);
      if (isEmpty(r)) hi = mid; else { lo = mid; best = r; }
    }
    var lr = largestOuterOnly(best), bb = bounds(lr);
    return { x: (bb.x0 + bb.x1) / 2, y: (bb.y0 + bb.y1) / 2, r: lo };
  }
  function circle(cx, cy, r) {
    var n = Math.max(24, Math.round(2 * Math.PI * r / 0.6)), p = [];
    for (var i = 0; i < n; i++) p.push({ X: Math.round((cx + r * Math.cos(2 * Math.PI * i / n)) * S), Y: Math.round((cy + r * Math.sin(2 * Math.PI * i / n)) * S) });
    return canon([p]);
  }

  function buildStamp(B, Pat, P, warn, log) {
    var base = P.stampBase, ph = P.patternH, m = new MeshBuilder();
    // plate + pattern (pattern points to -z)
    m.walls(B, 0, base, true);
    if (!isEmpty(Pat)) {
      m.walls(Pat, -ph, 0, true);
      m.face(B, Pat, 0, false);
      m.face(Pat, null, -ph, false);
    } else m.face(B, null, 0, false);
    // handle on top
    var handleH = P.handleH, top = base, layers = [];
    if (P.handleStyle === 'knob') {
      var pole = poleOfInaccessibility(B), r = Math.min(P.knobR || 9, pole.r - 1.0);
      if (r < 3) { warn.push('形状が細いため中央ノブを配置できません。台形持ち手に切り替えてください。'); }
      else layers.push({ reg: circle(pole.x, pole.y, r), z0: base, z1: base + handleH });
    } else {
      var M = Math.max(4, Math.round(handleH / 0.5)), dz = handleH / M;
      for (var k = 1; k <= M; k++) {
        var reg = offset(B, -k * dz);
        if (isEmpty(reg)) break;
        layers.push({ reg: reg, z0: base + (k - 1) * dz, z1: base + k * dz });
      }
      var eff = layers.length ? layers[layers.length - 1].z1 - base : 0;
      if (eff < handleH - 0.01) warn.push('形状が細いため持ち手の高さを ' + eff.toFixed(1) + 'mm に制限しました。');
    }
    if (layers.length) {
      m.face(B, layers[0].reg, base, true);
      for (k = 0; k < layers.length; k++) {
        m.walls(layers[k].reg, layers[k].z0, layers[k].z1, true);
        m.face(layers[k].reg, k + 1 < layers.length ? layers[k + 1].reg : null, layers[k].z1, true);
      }
      top = layers[layers.length - 1].z1;
    } else m.face(B, null, base, true);
    log && log('STAMP: ' + m.idx.length / 3 + ' 三角形');
    return { mesh: m.result(), zmin: Pat && !isEmpty(Pat) ? -ph : 0, zmax: top };
  }

  function buildCookie(C0, Pat, P) {
    var T = P.cookieT || 6, d = Math.min(P.patternH * 0.8, T - 1.5), m = new MeshBuilder();
    m.walls(C0, 0, T, true);
    m.face(C0, null, 0, false);
    if (!isEmpty(Pat)) {
      m.face(C0, Pat, T, true);
      m.face(Pat, null, T - d, true);
      m.walls(Pat, T - d, T, false);
    } else m.face(C0, null, T, true);
    return { mesh: m.result(), height: T };
  }

  // ------------------------------------------------------------ transforms
  /** rotate 180° about X then lift so zmin=0 (a proper rotation keeps orientation valid) */
  function flipForPrint(mesh, zTop) {
    var p = new Float32Array(mesh.positions.length);
    for (var i = 0; i < p.length; i += 3) { p[i] = mesh.positions[i]; p[i + 1] = -mesh.positions[i + 1]; p[i + 2] = zTop - mesh.positions[i + 2]; }
    return { positions: p, indices: mesh.indices };
  }

  // ------------------------------------------------------------ validation
  function validate(mesh, opt) {
    opt = opt || {};
    var P = mesh.positions, I = mesh.indices, nt = I.length / 3, nv = P.length / 3, t0 = Date.now();
    // weld by quantized position (independent of builder indices)
    var wm = new Map(), remap = new Uint32Array(nv), uniq = 0;
    for (var i = 0; i < nv; i++) {
      var key = Math.round(P[3 * i] * 1e4) + ',' + Math.round(P[3 * i + 1] * 1e4) + ',' + Math.round(P[3 * i + 2] * 1e4);
      var j = wm.get(key); if (j === undefined) { j = uniq++; wm.set(key, j); } remap[i] = j;
    }
    var T = new Uint32Array(I.length);
    for (i = 0; i < I.length; i++) T[i] = remap[I[i]];
    var edges = new Map(), degenerate = 0, faces = new Set(), dupFaces = 0;
    var vol = 0, minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
    for (i = 0; i < nv; i++) {
      var x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2];
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    var baseArea = 0;
    for (var t = 0; t < nt; t++) {
      var a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
      var ia = 3 * I[3 * t], ib = 3 * I[3 * t + 1], ic = 3 * I[3 * t + 2];
      var ux = P[ib] - P[ia], uy = P[ib + 1] - P[ia + 1], uz = P[ib + 2] - P[ia + 2];
      var vx = P[ic] - P[ia], vy = P[ic + 1] - P[ia + 1], vz = P[ic + 2] - P[ia + 2];
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var ar = Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
      if (a === b || b === c || a === c || ar < 1e-9) degenerate++;
      vol += (P[ia] * (P[ib + 1] * P[ic + 2] - P[ib + 2] * P[ic + 1]) - P[ia + 1] * (P[ib] * P[ic + 2] - P[ib + 2] * P[ic]) + P[ia + 2] * (P[ib] * P[ic + 1] - P[ib + 1] * P[ic])) / 6;
      if (nz < 0 && Math.abs(P[ia + 2] - minz) < 1e-4 && Math.abs(P[ib + 2] - minz) < 1e-4 && Math.abs(P[ic + 2] - minz) < 1e-4) baseArea += ar;
      var s = [a, b, c].sort(function (p, q) { return p - q; }).join(',');
      if (faces.has(s)) dupFaces++; else faces.add(s);
      var es = [[a, b], [b, c], [c, a]];
      for (var e = 0; e < 3; e++) {
        var u = es[e][0], w = es[e][1], k2 = u < w ? u + '_' + w : w + '_' + u;
        var rec = edges.get(k2); if (!rec) { rec = [0, 0]; edges.set(k2, rec); }
        if (u < w) rec[0]++; else rec[1]++;
      }
    }
    var boundary = 0, nonManifold = 0, badOrient = 0;
    edges.forEach(function (r) {
      var n = r[0] + r[1];
      if (n === 1) boundary++; else if (n > 2) nonManifold++; else if (r[0] !== 1) badOrient++;
    });
    // connected components (union-find over welded vertices)
    var par = new Int32Array(uniq); for (i = 0; i < uniq; i++) par[i] = i;
    function f(x) { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; }
    for (t = 0; t < nt; t++) { var r1 = f(T[3 * t]), r2 = f(T[3 * t + 1]), r3 = f(T[3 * t + 2]); par[r2] = r1; par[f(r3)] = r1; }
    var comps = new Set(); for (t = 0; t < nt; t++) comps.add(f(T[3 * t]));
    var si = opt.skipSelfIntersect ? null : selfIntersections(P, I, T, opt.timeLimit || 6000);
    return {
      triangles: nt, vertices: uniq,
      closed: boundary === 0, boundaryEdges: boundary, nonManifoldEdges: nonManifold, badOrientedEdges: badOrient,
      degenerate: degenerate, duplicateFaces: dupFaces, components: comps.size,
      volume: vol, normalsOutward: vol > 0,
      size: [maxx - minx, maxy - miny, maxz - minz], min: [minx, miny, minz], max: [maxx, maxy, maxz],
      baseArea: baseArea,
      selfIntersections: si ? si.count : null, selfIntersectChecked: si ? si.complete : false,
      ms: Date.now() - t0
    };
  }

  // segment-triangle (strict interior) test for non-adjacent triangles
  function segTri(px, py, pz, qx, qy, qz, A, B, C) {
    var e1x = B[0] - A[0], e1y = B[1] - A[1], e1z = B[2] - A[2], e2x = C[0] - A[0], e2y = C[1] - A[1], e2z = C[2] - A[2];
    var dx = qx - px, dy = qy - py, dz = qz - pz;
    var hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    var det = e1x * hx + e1y * hy + e1z * hz;
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz) * Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z) * Math.sqrt(e2x * e2x + e2y * e2y + e2z * e2z);
    if (Math.abs(det) < 1e-9 * len) return false; // parallel / coplanar: ignored
    var inv = 1 / det, sx = px - A[0], sy = py - A[1], sz = pz - A[2];
    var u = (sx * hx + sy * hy + sz * hz) * inv; var E = 1e-7;
    if (u < E || u > 1 - E) return false;
    var qx2 = sy * e1z - sz * e1y, qy2 = sz * e1x - sx * e1z, qz2 = sx * e1y - sy * e1x;
    var v = (dx * qx2 + dy * qy2 + dz * qz2) * inv;
    if (v < E || u + v > 1 - E) return false;
    var tt = (e2x * qx2 + e2y * qy2 + e2z * qz2) * inv;
    return tt > E && tt < 1 - E;
  }
  function selfIntersections(P, I, T, limit) {
    var nt = I.length / 3, t0 = Date.now();
    var minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (var i = 0; i < P.length; i += 3) { if (P[i] < minx) minx = P[i]; if (P[i] > maxx) maxx = P[i]; if (P[i + 1] < miny) miny = P[i + 1]; if (P[i + 1] > maxy) maxy = P[i + 1]; }
    var cs = Math.max(0.6, Math.sqrt((maxx - minx) * (maxy - miny) / Math.max(1, nt / 6)));
    var gx = Math.ceil((maxx - minx) / cs) + 1, grid = new Map();
    var tb = new Float32Array(nt * 6);
    for (var t = 0; t < nt; t++) {
      var x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (var k = 0; k < 3; k++) { var o = 3 * I[3 * t + k]; x0 = Math.min(x0, P[o]); x1 = Math.max(x1, P[o]); y0 = Math.min(y0, P[o + 1]); y1 = Math.max(y1, P[o + 1]); z0 = Math.min(z0, P[o + 2]); z1 = Math.max(z1, P[o + 2]); }
      tb.set([x0, y0, z0, x1, y1, z1], t * 6);
      for (var cx = Math.floor((x0 - minx) / cs); cx <= Math.floor((x1 - minx) / cs); cx++)
        for (var cy = Math.floor((y0 - miny) / cs); cy <= Math.floor((y1 - miny) / cs); cy++) {
          var key = cy * gx + cx, arr = grid.get(key); if (!arr) { arr = []; grid.set(key, arr); } arr.push(t);
        }
    }
    var count = 0, complete = true, seen = new Set();
    function V(t, k) { var o = 3 * I[3 * t + k]; return [P[o], P[o + 1], P[o + 2]]; }
    var cells = Array.from(grid.values());
    outer:
    for (var c = 0; c < cells.length; c++) {
      if ((c & 63) === 0 && Date.now() - t0 > limit) { complete = false; break; }
      var L = cells[c];
      for (var a = 0; a < L.length; a++) for (var b = a + 1; b < L.length; b++) {
        var ta = L[a], tb2 = L[b];
        var A6 = ta * 6, B6 = tb2 * 6;
        if (tb[A6 + 3] < tb[B6] || tb[B6 + 3] < tb[A6] || tb[A6 + 4] < tb[B6 + 1] || tb[B6 + 4] < tb[A6 + 1] || tb[A6 + 5] < tb[B6 + 2] || tb[B6 + 5] < tb[A6 + 2]) continue;
        var sa = T[3 * ta], sb = T[3 * ta + 1], sc = T[3 * ta + 2], ra = T[3 * tb2], rb = T[3 * tb2 + 1], rc = T[3 * tb2 + 2];
        if (sa === ra || sa === rb || sa === rc || sb === ra || sb === rb || sb === rc || sc === ra || sc === rb || sc === rc) continue;
        var pk = ta < tb2 ? ta * nt + tb2 : tb2 * nt + ta; if (seen.has(pk)) continue; seen.add(pk);
        var a0 = V(ta, 0), a1 = V(ta, 1), a2 = V(ta, 2), b0 = V(tb2, 0), b1 = V(tb2, 1), b2 = V(tb2, 2);
        if (segTri(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b0, b1, b2) || segTri(a1[0], a1[1], a1[2], a2[0], a2[1], a2[2], b0, b1, b2) || segTri(a2[0], a2[1], a2[2], a0[0], a0[1], a0[2], b0, b1, b2) ||
          segTri(b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], a0, a1, a2) || segTri(b1[0], b1[1], b1[2], b2[0], b2[1], b2[2], a0, a1, a2) || segTri(b2[0], b2[1], b2[2], b0[0], b0[1], b0[2], a0, a1, a2)) {
          count++; if (count > 50) break outer;
        }
      }
    }
    return { count: count, complete: complete };
  }

  // min distance from every vertex of region a to edges of region b (mm)
  function minBoundaryDistance(a, b) {
    var pa = regionPaths(a), pb = regionPaths(b), best = Infinity;
    for (var i = 0; i < pa.length; i++) for (var k = 0; k < pa[i].length; k += 1) {
      var px = pa[i][k].X, py = pa[i][k].Y;
      for (var j = 0; j < pb.length; j++) {
        var q = pb[j], n = q.length;
        for (var m = 0; m < n; m++) {
          var A = q[m], B = q[(m + 1) % n], dx = B.X - A.X, dy = B.Y - A.Y, l2 = dx * dx + dy * dy;
          var t = l2 ? ((px - A.X) * dx + (py - A.Y) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
          var ex = A.X + t * dx - px, ey = A.Y + t * dy - py, d = ex * ex + ey * ey;
          if (d < best) best = d;
        }
      }
    }
    return Math.sqrt(best) / S;
  }
  /** narrowest feature check: region survives an opening of radius r? returns area lost (mm²) */
  function thinFeatureArea(r, rad) {
    var opened = offset(offset(r, -rad), rad);
    return Math.max(0, regionArea(r) - regionArea(opened));
  }

  // ------------------------------------------------------------ main entry
  /**
   * input: { outline: [[ [x,y],... ]] mm (y up), pattern: [[...]] mm, params }
   * returns { cutter, stamp, cookie, cutterPrint, stampPrint, report }
   */
  function buildAll(input, progress) {
    var P = input.params, warn = [], info = [], logs = [];
    var prog = progress || function () {};
    function log(s) { logs.push(s); }
    prog(5, '外形を整形中');
    var C0 = largestOuterOnly(canon(mmToPaths(input.outline)));
    if (isEmpty(C0)) throw new Error('外形が見つかりません。TRACEで外周を確認してください。');
    // light morphological cleanup (removes needle spikes smaller than the blade can follow)
    var C0c = largestOuterOnly(offset(offset(C0, -0.3), 0.3));
    if (!isEmpty(C0c)) C0 = C0c;
    var bb = bounds(C0);
    if (bb.w < 15 || bb.h < 15) warn.push('クッキーが小さすぎます（15mm未満）。');

    prog(15, 'STAMPの外形を計算中');
    var clr = Math.max(0.05, P.clearance);
    var B = largestOuterOnly(offset(C0, -clr));
    if (isEmpty(B)) throw new Error('クリアランスが大きすぎてSTAMPが作れません。');
    var margin = Math.max(0.6, P.lineW * 0.6);
    var inner = offset(B, -margin);
    var Pat = { outers: [], holes: [] };
    if (input.pattern && input.pattern.length && !isEmpty(inner)) {
      var raw = canon(mmToPaths(input.pattern), CL.PolyFillType.pftEvenOdd);
      if (P.invert) raw = difference(inner, raw);
      // remove slivers thinner than ~half a nozzle line, then clip to stamp face
      var rad = Math.min(0.18, P.lineW * 0.2);
      raw = offset(offset(raw, -rad), rad);
      Pat = intersect(raw, inner);
      // drop islands that are too small to print
      var minA = Math.max(0.3, P.lineW * P.lineW * 0.6) * S * S;
      Pat = canon(Pat.outers.filter(function (o) { return area(o) > minA; }).concat(Pat.holes.filter(function (h) { return -area(h) > TINY_AREA * 5; })), CL.PolyFillType.pftEvenOdd);
      Pat = intersect(Pat, inner);
    }
    if (isEmpty(Pat)) info.push('内部模様がありません（STAMPは平面になります）。');

    prog(30, 'CUTTERを生成中');
    var cut = buildCutter(C0, P, log);
    prog(50, 'STAMPを生成中');
    var st = buildStamp(B, Pat, P, warn, log);
    prog(62, 'クッキーイメージを生成中');
    var ck = buildCookie(C0, Pat, P);

    prog(68, '干渉チェック中');
    var outside = difference(B, C0);
    var minClr = minBoundaryDistance(B, C0);
    var interference = { stampInsideCutter: isEmpty(outside), minClearance: minClr, ok: isEmpty(outside) && minClr >= clr * 0.95 - 0.005 };
    if (!interference.ok) warn.push('CUTTERとSTAMPが干渉する可能性があります（最小クリアランス ' + minClr.toFixed(2) + 'mm）。');
    if (clr < 0.2) warn.push('片側クリアランス ' + clr + 'mm は狭すぎる可能性があります（推奨 0.3〜0.6mm）。');
    if (clr > 1.5) warn.push('片側クリアランスが大きく、STAMPがガタつく可能性があります。');

    // printability (0.4 mm nozzle)
    if (P.tipT < 0.4) warn.push('刃先 ' + P.tipT + 'mm は0.4mmノズルの線幅より薄く、造形されない可能性があります。');
    else if (P.tipT < 0.8) info.push('刃先 ' + P.tipT + 'mm は1ライン幅で造形されます（Bambu Studioで「細い壁の検出」をONにすると確実です）。');
    if (P.wallT < 0.8) warn.push('CUTTERの壁厚 ' + P.wallT + 'mm は2ライン（0.8mm）未満で強度不足の恐れがあります。');
    if (P.lineW < 0.8) warn.push('模様の線幅 ' + P.lineW + 'mm は細く、スタンプがきれいに出ない可能性があります（推奨1mm以上）。');
    if (P.patternH < 1) warn.push('模様の高さが1mm未満だと生地に跡が残りにくくなります。');
    if (!isEmpty(Pat)) {
      var thin = thinFeatureArea(Pat, 0.2);
      if (thin > 0.5) warn.push('0.4mm未満の細い模様が約 ' + thin.toFixed(1) + 'mm² あります（造形で欠ける可能性）。線幅を太くしてください。');
    }
    if (P.flangeT < 1.2) warn.push('フランジが薄く、押したときに割れる可能性があります。');

    prog(72, 'メッシュ検証中（CUTTER）');
    var cutterPrint = flipForPrint(cut.mesh, cut.height);
    var stampPrint = flipForPrint(st.mesh, st.zmax);
    var vc = validate(cutterPrint, { timeLimit: P.siTime || 5000 });
    prog(86, 'メッシュ検証中（STAMP）');
    var vs = validate(stampPrint, { timeLimit: P.siTime || 5000 });
    prog(98, '完了処理');
    [['CUTTER', vc], ['STAMP', vs]].forEach(function (x) {
      var n = x[0], v = x[1];
      if (!v.closed) warn.push(n + ': 閉じていないメッシュ（境界エッジ ' + v.boundaryEdges + '）');
      if (v.nonManifoldEdges) warn.push(n + ': 非多様体エッジ ' + v.nonManifoldEdges);
      if (v.badOrientedEdges) warn.push(n + ': 法線の向きが不整合なエッジ ' + v.badOrientedEdges);
      if (!v.normalsOutward) warn.push(n + ': 法線が内向きです');
      if (v.duplicateFaces) warn.push(n + ': 重複面 ' + v.duplicateFaces);
      if (v.components !== 1) warn.push(n + ': 浮遊パーツを含みます（' + v.components + ' 個のシェル）');
      if (v.selfIntersections) warn.push(n + ': 自己交差の疑い ' + v.selfIntersections + ' 箇所');
      if (v.baseArea < 1) warn.push(n + ': 造形面（底面）が平坦ではありません');
    });
    return {
      cutter: cut.mesh, stamp: st.mesh, cookie: ck.mesh,
      cutterPrint: cutterPrint, stampPrint: stampPrint,
      report: {
        cookieSize: [bb.w, bb.h], cutterH: cut.height, stampZ: [st.zmin, st.zmax], cookieT: ck.height,
        patternArea: regionArea(Pat), patternLoops: Pat.outers.length + Pat.holes.length,
        cutterCheck: vc, stampCheck: vs, interference: interference,
        warnings: warn, info: info, logs: logs
      }
    };
  }

  var API = { buildAll: buildAll, validate: validate, _internal: { canon: canon, offset: offset, mmToPaths: mmToPaths, area: area } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.CFGeometry = API;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
