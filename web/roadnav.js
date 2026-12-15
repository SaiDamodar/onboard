// Road routes on the phone, offline: roads.js (tools/build_roads.py, OpenStreetMap) + A*. Nothing leaves the phone.
//   R = makeRoads(ROADS);  R.route([lat,lng], [lat,lng]) -> {km, pts:[[lat,lng]...], ck:[km at each point]} or null (outside the two areas)
//   R.along(route, [lat,lng]) -> {km done, off (km from the route)}
(function () {
  const SPEED = [34, 30, 27, 23, 14];      // km/h by road class: only to choose between roads; the time comes from your own pace
  function area(A) {
    const n = A.n.length / 2, la = new Float64Array(n), lo = new Float64Array(n);
    for (let i = 0, a = 0, b = 0; i < n; i++) { a += A.n[2 * i]; b += A.n[2 * i + 1]; la[i] = a / 1e5; lo[i] = b / 1e5; }
    const kx = 111.19 * Math.cos(A.box[0] * Math.PI / 180), ky = 111.19, dist = (a, b) => Math.hypot((a[0] - b[0]) * ky, (a[1] - b[1]) * kx);
    const out = Array.from({ length: n }, () => []), grid = new Map(), CELL = 0.004;
    const shape = e => { const [a, b, , , , mid] = A.e[e], p = [[la[a], lo[a]]]; let x = Math.round(la[a] * 1e5), y = Math.round(lo[a] * 1e5);
      for (let i = 0; i < mid.length; i += 2) { x += mid[i]; y += mid[i + 1]; p.push([x / 1e5, y / 1e5]); } p.push([la[b], lo[b]]); return p; };
    A.e.forEach(([a, b, c, one, m], e) => {
      out[a].push([b, e, m / 1000 / SPEED[c], 1]); if (!one) out[b].push([a, e, m / 1000 / SPEED[c], 0]);
      const s = shape(e), seen = new Set();
      for (let i = 0; i + 1 < s.length; i++) { const k = Math.max(1, Math.ceil(dist(s[i], s[i + 1]) / 0.2));
        for (let j = 0; j <= k; j++) { const key = Math.floor((s[i][0] + (s[i + 1][0] - s[i][0]) * j / k) / CELL) * 1e5 + Math.floor((s[i][1] + (s[i + 1][1] - s[i][1]) * j / k) / CELL); if (!seen.has(key)) { seen.add(key); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(e); } } }
    });
    function snap(p) {                       // nearest road: edge, share of it behind you, the point on it
      let best = null; const r0 = Math.floor(p[0] / CELL), c0 = Math.floor(p[1] / CELL);
      for (let ring = 1; ring <= 4 && !best; ring++) for (let r = r0 - ring; r <= r0 + ring; r++) for (let c = c0 - ring; c <= c0 + ring; c++) for (const e of grid.get(r * 1e5 + c) || []) {
        const s = shape(e); let run = 0;
        for (let i = 0; i + 1 < s.length; i++) {
          const vx = (s[i + 1][1] - s[i][1]) * kx, vy = (s[i + 1][0] - s[i][0]) * ky, L = Math.hypot(vx, vy) || 1e-9, u = Math.max(0, Math.min(1, ((p[1] - s[i][1]) * kx * vx + (p[0] - s[i][0]) * ky * vy) / L / L));
          const q = [s[i][0] + u * (s[i + 1][0] - s[i][0]), s[i][1] + u * (s[i + 1][1] - s[i][1])], d = dist(p, q);
          if (!best || d < best.d) best = { e, d, q, km: run + u * L, seg: i };
          run += L;
        }
      }
      return best;
    }
    function route(from, to) {
      const S = snap(from), T = snap(to); if (!S || !T) return null;
      const [sa, sb, sc, s1, sm] = A.e[S.e], [ta, tb, tc, t1, tm] = A.e[T.e], vs = SPEED[sc], vt = SPEED[tc], sl = sm / 1000, tl = tm / 1000, sk = Math.min(S.km, sl), tk = Math.min(T.km, tl);
      const cost = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Int32Array(n).fill(-1), done = new Uint8Array(n), H = [];
      const push = (f, x) => { let i = H.push([f, x]) - 1; while (i) { const j = (i - 1) >> 1; if (H[j][0] <= H[i][0]) break; [H[i], H[j]] = [H[j], H[i]]; i = j; } };
      const pop = () => { const t = H[0], l = H.pop(); if (H.length) { H[0] = l; let i = 0; for (;;) { let j = 2 * i + 1; if (j >= H.length) break; if (j + 1 < H.length && H[j + 1][0] < H[j][0]) j++; if (H[i][0] <= H[j][0]) break; [H[i], H[j]] = [H[j], H[i]]; i = j; } } return t; };
      const h = x => dist([la[x], lo[x]], to) / SPEED[0], start = (x, c) => { if (c < cost[x]) { cost[x] = c; push(c + h(x), x); } };
      start(sb, (sl - sk) / vs); if (!s1) start(sa, sk / vs);
      let bestEnd = Infinity, end = -1;       // -2: on the same road, straight there
      if (S.e === T.e && (tk >= sk || !s1)) { bestEnd = Math.abs(tk - sk) / vs; end = -2; }
      while (H.length) {
        const [f, x] = pop(); if (f >= bestEnd) break; if (done[x]) continue; done[x] = 1;
        if (x === ta && cost[x] + tk / vt < bestEnd) { bestEnd = cost[x] + tk / vt; end = x; }
        if (x === tb && !t1 && cost[x] + (tl - tk) / vt < bestEnd) { bestEnd = cost[x] + (tl - tk) / vt; end = x; }
        for (const [y, e, c] of out[x]) if (cost[x] + c < cost[y]) { cost[y] = cost[x] + c; prev[y] = x; via[y] = e; push(cost[y] + h(y), y); }
      }
      if (end === -1) return null;
      const part = (e, k0, k1, seg0, seg1, q0, q1) => { const s = shape(e); return k0 <= k1 ? [q0, ...s.slice(seg0 + 1, seg1 + 1), q1] : [q0, ...s.slice(seg1 + 1, seg0 + 1).reverse(), q1]; };
      let pts;
      if (end === -2) pts = part(S.e, sk, tk, S.seg, T.seg, S.q, T.q);
      else {
        const chain = []; let x = end; while (prev[x] >= 0) { const s = shape(via[x]); chain.push(A.e[via[x]][1] === x && A.e[via[x]][0] === prev[x] ? s : s.reverse()); x = prev[x]; }
        const s = shape(S.e), t = shape(T.e);
        pts = [S.q, ...(x === sb && !(x === sa) && cost[x] === (sl - sk) / vs ? s.slice(S.seg + 1) : s.slice(0, S.seg + 1).reverse())];
        chain.reverse().forEach(c => pts.push(...c.slice(1)));
        pts.push(...(end === ta && cost[end] + tk / vt === bestEnd ? t.slice(1, T.seg + 1) : t.slice(T.seg + 1, -1).reverse()), T.q);
      }
      const ck = [0]; for (let i = 1; i < pts.length; i++) ck.push(ck[i - 1] + dist(pts[i - 1], pts[i]));
      return { pts, ck, km: ck[ck.length - 1], snap: S.d, kx };
    }
    return { box: A.box, route, lines: cls => A.e.map((e, i) => e[2] <= cls ? shape(i) : null).filter(Boolean), has: ([a, b]) => a > A.box[0] && a < A.box[2] && b > A.box[1] && b < A.box[3] };
  }
  window.makeRoads = list => {
    const areas = list.map(a => ({ box: a.box, a, go: null }));       // built on first use (~50 ms)
    const inBox = (b, p) => p[0] > b[0] && p[0] < b[2] && p[1] > b[1] && p[1] < b[3];
    return {
      route(from, to) { const x = areas.find(q => inBox(q.box, from) && inBox(q.box, to)); if (!x) return null; return (x.go ||= area(x.a)).route(from, to); },
      lines(p, cls) { const x = areas.find(q => inBox(q.box, p)); return x ? (x.go ||= area(x.a)).lines(cls) : []; },      // the bigger roads around, for the map
      along(r, p, from = 0) {                 // nearest point of the route (never searched behind `from` km by more than 0.3)
        let b = { km: 0, off: Infinity };
        for (let i = 0; i + 1 < r.pts.length; i++) {
          if (r.ck[i + 1] < from - 0.3) continue;
          const s = r.pts[i], t = r.pts[i + 1], vx = (t[1] - s[1]) * r.kx, vy = (t[0] - s[0]) * 111.19, L2 = vx * vx + vy * vy || 1e-12, u = Math.max(0, Math.min(1, ((p[1] - s[1]) * r.kx * vx + (p[0] - s[0]) * 111.19 * vy) / L2));
          const off = Math.hypot((p[1] - s[1]) * r.kx - u * vx, (p[0] - s[0]) * 111.19 - u * vy);
          if (off < b.off) b = { km: r.ck[i] + u * (r.ck[i + 1] - r.ck[i]), off };
        }
        return b;
      },
    };
  };
})();
