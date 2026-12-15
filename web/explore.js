"use strict";
// ---------- Map: pick any two places on the MMR map -> the best way there (trains, metro, walks), timed from where you are ----------
// Tap the map: it zooms there. Tap a station: confirm with ✓ (✕ to try again). Where you're going: a clear tap on one station
// is enough. Then the home screen shows that trip exactly like the daily one (showTrip in index.html). The older in-map card below
// (#<s>/explore/go) is no longer reached.
// Then everything else fades, the camera fits the journey above a card (the daily commute card: when to leave,
// reach the start station by, the ticket, the next trains), and a glow draws the path start to end.
// URL: #<s>/explore is the picker, #<s>/explore/go the chosen trip with its card. Back closes the card, then the map.
// Uses (from index.html / trip.js, at call time): NET, LINES, LINE_COLOR, RT, SN, COORD, codeOf, fmt, fmtS, hm, untilTxt, bigParts,
// nowMin, where, reach, legNow, isTT, WALK, WAIT, ROAD_X, roadKmh, roadMins, roadRoute, kmBetween, canMake, heroOf, viaTxt, keepJ,
// openTrip, railLine, textW, fitTitle, morph, route, closeSheet, FPS, GEO, gpsAllowed.
const XLS = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const X = { k: 1, cx: 0, cy: 0, from: null, to: null, pick: null, built: false, sel: null, sig: "", shown: false, anim: null,
            last: null };
const xFeel = k => { try { window.FEEL && FEEL[k] && FEEL[k](); } catch {} };
const xCalm = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
const xCardHash = () => decodeURIComponent(location.hash.slice(1)).split("/")[2] === "go";
const xRouteOn = () => xCardHash() && !!X.from && !!X.to;
let SEGLINE = null;
function segLines() {
  if (SEGLINE) return SEGLINE;
  SEGLINE = {};
  const add = (f, line) => { for (let i = 0; i + 3 < f.length; i += 3) { const a = f[i], b = f[i + 3]; SEGLINE[a < b ? `${a}-${b}` : `${b}-${a}`] ||= line; } };
  NET.trains.forEach(t => add(t[6], NET.lines[t[1]][0]));
  (NET.metro || []).forEach(m => add(m[6], NET.lines[m[1]][0]));
  return SEGLINE;
}
function xFrame() {
  const W = innerWidth, H = innerHeight, st = NET.stations;
  const XY = ([la, lo]) => [lo * Math.cos(19.1 * Math.PI / 180), -la];
  // open on the core (Churchgate - Virar - Kalyan - Panvel); the far ends (Dahanu, Kasara, Karjat) are a drag away
  const core = st.filter(s => s[1] > 18.88 && s[1] < 19.47 && s[2] > 72.78 && s[2] < 73.2);
  const P = (core.length > 20 ? core : st).map(s => XY([s[1], s[2]])), x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])), y0 = Math.min(...P.map(p => p[1])), y1 = Math.max(...P.map(p => p[1]));
  const top = 96, bot = 40, sc = Math.min((W - 24) / (x1 - x0), (H - top - bot) / (y1 - y0));
  const ox = (W - (x1 - x0) * sc) / 2, oy = top + ((H - top - bot) - (y1 - y0) * sc) / 2;
  const pr = ll => { const [x, y] = XY(ll); return [ox + (x - x0) * sc, oy + (y - y0) * sc]; };
  return { W, H, pr, path: arr => arr.map((q, i) => (i ? "L" : "M") + pr(q).map(v => v.toFixed(1)).join(",")).join("") };
}
function xBuild() {
  const el = document.getElementById("xmap");
  if (!X.built || X.W !== innerWidth || X.H !== innerHeight) {
    const F = xFrame(); Object.assign(X, { F, W: F.W, H: F.H, k: 1, cx: F.W / 2, cy: F.H / 2, built: true, sig: "", shown: false });
    const SL = segLines();
    const bg = window.LINES ? `<path d="${LINES.bg.water.map(F.path).join("")}" class="water"/><path d="${LINES.bg.road.map(F.path).join("")}" class="road"/>` : "";
    const rails = window.LINES ? Object.entries(LINES.seg).map(([k, v]) => `<path d="${F.path(v)}" class="xl" style="stroke:${LINE_COLOR[SL[k]] || "#888"}"/>`).join("") : "";
    el.innerHTML = `<svg class="map" id="xsvg" width="${F.W}" height="${F.H}" viewBox="0 0 ${F.W} ${F.H}">${bg}<g id="xrails">${rails}</g><g id="xroute"></g><g id="xst"></g></svg>
      <div class="fhead"><div><div class="ft" id="xt"></div><div class="fs" id="xs"></div></div><div class="fbtns"><button class="vt" id="xout" data-lg="mapbtn" data-glass-host onclick="xZoom(1)">All</button><button class="x" data-lg="mapbtn" data-glass-host onclick="xExit()" aria-label="Close the map">✕</button></div></div>
      <div class="xbar glass" id="xbar" data-lg="mappanel" data-glass-host></div><div class="xcard xcard-g" id="xcardg" data-lg="mappanel" data-glass-host aria-hidden="true"></div><div class="xcard" id="xcard" data-glass-skip></div>`;
    window.glassTwin && glassTwin(document.getElementById("xcardg"), document.getElementById("xcard"));
    el.classList.remove("xroute", "xgone");
    xBind();
  }
}
// fresh: the map has just come up (from the main screen or back from the journey map)
function xOpen(fresh) {
  xBuild();
  if (xCardHash() && !(X.from && X.to)) {
    if (X.last) [X.from, X.to] = X.last;
    else history.replaceState(null, "", "#" + (route().s || "") + "/explore");
  }
  if (fresh && !xCardHash() && X.last && !X.from && !X.pick) { [X.from, X.to] = X.last; return xGo(); }     // reopening: back to the chosen trip
  if (!xCardHash() && X.shown) { X.from = X.to = null; X.sel = null; xUnroute(); }                          // Back from the card: the picker
  xPaint();
}
function xExit() {
  if (route().sub !== "explore") return; const back = xCardHash() ? 2 : 1;
  if (history.length > back) { history.go(-back); setTimeout(() => { if (route().sub === "explore") location.replace("#" + (route().s || "")); }, 350); } else location.replace("#" + (route().s || ""));
}
const XBIG = new Set(["Thane", "Nerul", "Dadar", "CSMT", "Churchgate", "Kurla", "Andheri", "Borivali", "Virar", "Kalyan", "Panvel", "Vashi", "Belapur CBD", "Ghatkopar", "Bandra", "Karjat", "Kasara", "Uran", "Dombivli", "Mumbra", "Wadala Road", "Bhandup", "Mulund", "Vikhroli", "Goregaon", "Malad", "Kandivali", "Bhayandar", "Vasai Road", "Nalasopara", "Chembur", "Mankhurd", "Airoli", "Ghansoli", "Turbhe", "Kharghar", "Seawood Darave Karave", "Mumbai Central", "Lower Parel", "Matunga", "Sion", "Badlapur", "Ambernath", "Titwala", "Versova", "Aarey JVLR", "Cuffe Parade"]);
let XLINES = null;
function xStationLines() {            // how many lines stop at each station (interchanges count more)
  if (XLINES) return XLINES;
  const by = {}; const add = (f, l) => { for (let i = 0; i < f.length; i += 3) (by[f[i]] ||= new Set()).add(l); };
  NET.trains.forEach(t => add(t[6], t[1])); (NET.metro || []).forEach(m => add(m[6], m[1]));
  (NET.walk || []).forEach(([a, b]) => { (by[a] ||= new Set()).add("w" + b); });
  XLINES = {}; NET.stations.forEach((s, i) => XLINES[s[0]] = by[i] ? by[i].size : 0); return XLINES;
}
function xView() { const w = X.W / X.k, h = X.H / X.k; return [X.cx - w / 2, X.cy - h / 2, w, h]; }
function xPaint() {
  const F = X.F, k = X.k, svg = document.getElementById("xsvg"); if (!svg) return;
  if (xRouteOn()) return xRoutePaint();
  xRest(); svg.setAttribute("viewBox", xView().map(v => v.toFixed(1)).join(" "));
  const [vx, vy, vw] = xView(), sc = X.W / vw, hdr = 96, barEl = document.getElementById("xbar");
  const foot = barEl && barEl.classList.contains("on") ? X.H - barEl.offsetHeight - 20 : X.H - 4;
  const lines = xStationLines(), rank = st => (st[0] === X.from || st[0] === X.to || st[0] === X.pick ? 100 : 0) + (XBIG.has(st[0]) ? 20 : 0) + lines[st[0]] * 5;
  // dots: small points; interchanges a touch bigger; picked ones bold
  const pts = NET.stations.map(st => { const [x, y] = F.pr([st[1], st[2]]); return { st, x, y, sx: (x - vx) * sc, sy: (y - vy) * sc }; });
  const vis = pts.filter(q => q.sx > -20 && q.sx < X.W + 20 && q.sy > hdr - 10 && q.sy < X.H + 20);
  const boxes = vis.map(q => [q.sx - 6, q.sy - 6, q.sx + 6, q.sy + 6]);          // labels keep clear of every dot
  const hit = (b) => boxes.some(o => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]);
  const labs = [];
  for (const q of [...vis].sort((u, v) => rank(v.st) - rank(u.st))) {
    const sel = rank(q.st) >= 100, fz = sel ? 14 : XBIG.has(q.st[0]) ? 12.5 : 11.5, wt = sel ? 750 : XBIG.has(q.st[0]) ? 600 : 450;
    const w = textW(q.st[0], wt, fz), h = fz + 2;
    for (const [dx, dy, anc] of [[10, 4, "start"], [-10, 4, "end"], [0, -10, "middle"], [0, 19, "middle"], [10, -9, "start"], [10, 17, "start"], [-10, -9, "end"], [-10, 17, "end"]]) {
      const x0 = anc === "start" ? q.sx + dx : anc === "end" ? q.sx + dx - w : q.sx - w / 2, bx = [x0 - 2, q.sy + dy - fz, x0 + w + 2, q.sy + dy + 3];
      if (bx[0] < 4 || bx[2] > X.W - 4 || bx[1] < hdr || bx[3] > foot) continue;
      if (hit(bx)) continue;
      boxes.push(bx); labs.push({ q, x: vx + (anc === "end" ? q.sx + dx : anc === "middle" ? q.sx : q.sx + dx) / sc, y: vy + (q.sy + dy) / sc, anc, fz, wt, sel }); break;
    }
  }
  document.getElementById("xst").innerHTML = labs.map(l => `<text x="${l.x}" y="${l.y}" text-anchor="${l.anc}" style="font-size:${l.fz / k}px;font-weight:${l.wt}" class="xn${l.sel ? " sel" : ""}">${l.q.st[0]}</text>`).join("")
    + vis.map(q => { const sel = rank(q.st) >= 100, ic = lines[q.st[0]] > 1;           // dots last: always whole, on top
      return `<circle cx="${q.x}" cy="${q.y}" r="${(sel ? 5.5 : ic ? 2.6 : 1.9) / k}" class="xd${sel ? " sel" : ic ? " ic" : ""}"/>`; }).join("");
  const step = !X.from ? "from" : !X.to ? "to" : "done";
  document.getElementById("xt").textContent = step === "done" ? `${X.from} → ${X.to}` : step === "from" ? "Where from?" : `From ${X.from}. Where to?`;
  document.getElementById("xout").style.visibility = "";  fitTitle(document.getElementById("xt"));     // size with All showing (the narrower case)
  document.getElementById("xs").textContent = step === "done" ? "" : k < 2.5 ? "Tap to zoom" : "Tap a station";
  document.getElementById("xout").style.visibility = k > 1.01 || Math.abs(X.cx - X.W / 2) > 2 || Math.abs(X.cy - X.H / 2) > 2 ? "" : "hidden";
  const bar = document.getElementById("xbar");
  const rec = (XLS.get("xRecent") || []).slice(0, 3);
  if (X.pick) bar.innerHTML = `<div class="xq">${step === "from" ? "Start at" : "Go to"} <b>${X.pick}</b>?</div><button class="xno" data-lg="mapbtn" data-glass-host onclick="xNo()" aria-label="No">✕</button><button class="xyes" data-lg="solid" data-glass-host onclick="xYes()" aria-label="Yes">✓</button>`;
  else if (step === "from" && rec.length) bar.innerHTML = `<div class="xrec">${rec.map(([a, b], i) => `<button class="xchip press" data-lg="mapbtn" data-glass-host data-rec="${i}">${a} → ${b}</button>`).join("")}</div>`;
  else bar.innerHTML = "";
  const was = bar.classList.contains("on"), h0 = bar.offsetHeight;
  bar.classList.toggle("on", !!bar.innerHTML);
  if (bar.classList.contains("on") !== was || (was && bar.offsetHeight !== h0)) { if (!X.relay) { X.relay = 1; xPaint(); X.relay = 0; return; } }   // names re-placed around the bar
  bar.querySelectorAll("[data-rec]").forEach(b => b.onclick = () => { const r = rec[+b.dataset.rec]; xFeel("select"); X.from = r[0]; X.to = r[1]; X.pick = null; xGo(); });
}
// while it moves, the drawn picture is moved (the GPU does it); it is drawn again, names placed afresh, once it rests
function xMove() {
  const svg = document.getElementById("xsvg"); if (!svg) return; const b = X.b || (X.b = { k: X.k, cx: X.cx, cy: X.cy }), q = X.k / b.k;
  svg.style.willChange = "transform"; svg.style.transform = `translate(${(X.W / 2 * (1 - q) + (b.cx - X.cx) * X.k).toFixed(2)}px, ${(X.H / 2 * (1 - q) + (b.cy - X.cy) * X.k).toFixed(2)}px) scale(${q.toFixed(5)})`;
}
function xRest() { const svg = document.getElementById("xsvg"); X.b = null; if (svg) { svg.style.transform = ""; svg.style.willChange = ""; } }
function xZoom(k, cx, cy, ms = 260) {            // animate to zoom k around (cx, cy) in map units
  X.b = X.b || { k: X.k, cx: X.cx, cy: X.cy }; const a = { k: X.k, cx: X.cx, cy: X.cy }, b = { k, cx: k === 1 ? X.W / 2 : cx, cy: k === 1 ? X.H / 2 : cy }, t0 = performance.now();
  FPS.touch = Date.now();
  const f = now => { const u = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - u, 3);
    X.k = a.k + (b.k - a.k) * e; X.cx = a.cx + (b.cx - a.cx) * e; X.cy = a.cy + (b.cy - a.cy) * e;
    xMove(); if (u < 1) requestAnimationFrame(f); else xPaint(); };
  requestAnimationFrame(f);
}
function xBind() {
  const svg = document.getElementById("xsvg"); let d = null;
  svg.onpointerdown = e => { if (X.anim) return; d = { x: e.clientX, y: e.clientY, cx: X.cx, cy: X.cy, moved: false }; X.b = X.b || { k: X.k, cx: X.cx, cy: X.cy }; svg.setPointerCapture(e.pointerId); };
  svg.onpointermove = e => { if (!d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.hypot(dx, dy) > 10) d.moved = true;
    if (d.moved) { X.cx = d.cx - dx / X.k; X.cy = d.cy - dy / X.k; const w = X.W / X.k / 2, h = X.H / X.k / 2; X.cx = Math.max(-w * .6, Math.min(X.W + w * .6, X.cx)); X.cy = Math.max(-X.H * 1.5, Math.min(X.H * 1.5 + h, X.cy)); xMove(); } };
  svg.onpointercancel = () => { if (d && d.moved) xPaint(); d = null; };
  svg.onpointerup = e => {
    if (!d) return; const moved = d.moved; d = null; if (moved) return xPaint(); if (xRouteOn()) return;
    const [vx, vy, vw] = xView(), s = X.W / vw, mx = vx + e.clientX / s, my = vy + e.clientY / s;
    if (X.k < 2.5) { X.pick = null; xFeel("tap"); return xZoom(5, mx, my); }
    let best = null, bd = 1e9, bd2 = 1e9;          // nearest station within a finger's reach, and how far the next one is
    for (const st of NET.stations) { const [x, y] = X.F.pr([st[1], st[2]]), dd = Math.hypot((x - mx) * s, (y - my) * s); if (dd < bd) { bd2 = bd; bd = dd; best = st[0]; } else if (dd < bd2) bd2 = dd; }
    if (bd >= 48) return;
    // where to: a tap right on one station needs no ✓; near two of them, ask
    if (X.from && !X.to && best !== X.from && bd < 22 && bd2 > Math.max(2.2 * bd, 30)) { X.pick = best; xFeel("select"); return xYes(); }
    xFeel("tap"); X.pick = best; xPaint();
  };
}
function xNo() { X.pick = null; xPaint(); }
function xYes() {
  if (!X.from) { X.from = X.pick; X.pick = null; xFeel("select"); xPaint(); xZoom(1); return; }
  if (X.pick === X.from) { X.pick = null; return xPaint(); }
  X.to = X.pick; X.pick = null; xFeel("select"); xGo();
}
function xReset() { X.from = X.to = X.pick = null; X.last = null; X.sel = null; XLS.set("xLast", null); if (xCardHash()) history.back(); else { xUnroute(); xPaint(); xZoom(1); } }
// both ends chosen: remember them, show the trip (its own history entry, so Back closes the card first)
function xGo() {
  const a = X.from, b = X.to;
  const rec = (XLS.get("xRecent") || []).filter(([p, q]) => !(p === a && q === b)); rec.unshift([a, b]); XLS.set("xRecent", rec.slice(0, 4));
  X.from = X.to = X.pick = null; X.last = null; X.k = 1; X.cx = X.W / 2; X.cy = X.H / 2;
  // the same tap's click comes after the finger lifts, when the new screen's ticket is already under it: drop that one click
  const eat = e => { e.stopPropagation(); e.preventDefault(); }; addEventListener("click", eat, { capture: true, once: true }); setTimeout(() => removeEventListener("click", eat, { capture: true }), 60);
  showTrip(a, b);      // the home screen, for this trip (index.html)
}
function xSwap() { [X.from, X.to] = [X.to, X.from]; xFeel("select"); xGo(); }

// ---------- the chosen trip: card + journey ----------
const XRD = {}, XJC = new Map();
// minutes from where you are to the start station, and how honest that number is
function xReach(A) {
  const w = where(), c = COORD(A);
  if (!w || !c) return { mins: reach(A), none: true };
  const d = kmBetween(w.xy, c);
  if (d < 0.25 && w.acc <= 150) return { mins: Math.max(1, reach(A)), at: true, d };
  let km = null;
  if (d <= 40) { const key = w.xy.map(v => v.toFixed(3)).join() + "|" + A; if (!(key in XRD)) { if (Object.keys(XRD).length > 60) for (const q in XRD) delete XRD[q]; const r = roadRoute(w.xy, c); XRD[key] = r ? r.km : null; } km = XRD[key]; }
  const own = isTT() && WALK[A] && d <= 60 ? legNow(A) : null;              // your two stations: the learned door/road times
  // what this phone has learned about your own door: exact from the door, and as a pace on the way
  const door = !own && doorXY(A), pace = door ? Math.min(1.8, Math.max(.6, doorRoad(A) / Math.max(1, roadGuess(A)))) : 1;
  if (door && atDoor(A, w)) return { mins: Math.max(1, doorRoad(A) + walkMins(A)), d, km: km != null ? km : d * ROAD_X, old: !w.fresh, age: Math.round(w.age) };
  const mins = own && own.mode !== "door" ? own.mins : Math.max(1, Math.round((km != null ? WAIT + km / roadKmh() * 60 : d > 40 ? d * ROAD_X / 45 * 60 : roadMins(d)) * pace + walkMins(A) - (w.fresh ? 0 : Math.min(w.age, 10))));
  return { mins, d, km: km != null ? km : d * ROAD_X, old: !w.fresh, age: Math.round(w.age) };
}
const xKey = j => j.legs.filter(l => !l.walk).map(l => l.train[0] + "@" + l.dep).join("+");
const xSig = j => X.from + ">" + X.to + "|" + j.legs.map(l => (l.walk ? "w" : NET.lines[l.train[1]][0]) + ":" + l.stops.join(".")).join("/");
function xTrains(A, B, from) {
  const key = `${A}|${B}|${Math.floor(from)}|${new Date().getDay()}`;
  if (!XJC.has(key)) { if (XJC.size > 20) XJC.clear(); XJC.set(key, RT ? RT.next(RT.find(A), RT.find(B), Math.floor(from), new Date().getDay(), 8) : []); }
  return XJC.get(key);
}
function xCardHtml(A, B, now) {
  const R = xReach(A), list = xTrains(A, B, R.at ? now - 0.5 : now + R.mins - 1), ok = list.filter(x => canMake(A, x.dep, R.mins, now));   // from when you can be there
  const j = (X.sel && ok.find(x => xKey(x) === X.sel)) || (ok.length ? heroOf(ok, B) : list[list.length - 1]);
  const ctl = `<div class="xcb"><button class="xib" data-x="swap" aria-label="Swap direction">⇅</button><button class="xib wide" data-x="new" aria-label="New route">New route</button><button class="xib" data-x="close" aria-label="Close">✕</button></div>`;
  if (!j) return { j: null, html: `<div class="xch"><div class="lead">${A} → ${B}</div>${ctl}</div><div class="hint">No way found from ${A} to ${B} today.</div>` };
  X.sel = xKey(j);
  const left = j.dep - now, go = j.beAt - R.mins - now, tomorrow = j.dep >= 1440 + 3 * 60, B_ = n => `<b>${n}</b>`;
  const big = m => `<div class="big">${bigParts(m).map(([n, u]) => `<span class="n">${n}</span><span class="u">${u}</span>`).join("")}</div>`;
  const leaveFirst = go >= 1 && !R.at;
  const lead = leaveFirst ? "Leave in" : tomorrow ? "First train tomorrow in" : "Next train in";
  const h1 = leaveFirst ? `Train at ${B_(fmt(j.dep))} from ${A}, in ${untilTxt(left)}`
    : R.at ? (j.beAt - now >= 1 ? `You're at ${A} · on the platform by ${B_(fmt(j.beAt))}` : `You're at ${A}`)
    : !ok.length ? `Can't make the next trains from here` : left - R.mins >= 1 ? `Leave now` : `Leave now, it's tight`;
  const loc = GEO.denied || GEO.off || !gpsAllowed() ? "Location off" : "No location yet";
  const h2 = R.at ? "" : R.none ? `${loc} · ${isTT() && WALK[A] ? `timed from ${PLACE(A) || "home"}, ${untilTxt(R.mins)} to ${A}` : `guessed ${untilTxt(R.mins)} to ${A}`}`
    : `Reach ${A} by ${B_(fmt(now + R.mins))} · ${R.km < 10 ? R.km.toFixed(1) : Math.round(R.km)} km, ~${untilTxt(R.mins)}${R.old ? ` · location ${R.age} min old` : ""}`;
  const pf = (j.legs.find(l => !l.walk) || {}).pf;
  const rows = ok.filter(x => x !== j && x.dep >= now - 0.5).slice(0, 3).map(x => `<div class="row" data-xj="${xKey(x)}"><div><div class="t">${fmtS(x.dep)}</div><div class="d">${[viaTxt(x) || "direct", `reaches ${fmt(x.arr)}`].join(" · ")}</div></div><div class="in">${untilTxt(x.dep - now)}</div></div>`).join("");
  const html = `<div class="grab"></div><div class="xch"><div class="lead">${lead}</div>${ctl}</div>${big(leaveFirst ? go : left)}
    <div class="hint">${h1}</div>${h2 ? `<div class="hint xreach">${h2}</div>` : ""}
    <div class="ticket glass shimmer press" data-lg="card" data-glass-host data-xtrip="1">
    <div class="route">
      <div class="end"><div class="code">${codeOf(A)}</div><div class="stn">${A}</div><div class="tm">${fmtS(j.dep)}</div></div>
      <div class="track"><span>${Math.round(j.arr - j.dep)} min${j.changes ? ` · ${j.changes} change${j.changes > 1 ? "s" : ""}` : ""}</span></div>
      <div class="end r"><div class="code">${codeOf(B)}</div><div class="stn">${B}</div><div class="tm">${fmtS(j.arr)}</div></div>
    </div>
    ${j.changes ? `<div class="via">${viaTxt(j).replace(/^change at /, "Change at ")}</div>` : ""}${pf ? `<div class="pf">${pf.replace("|", "-")}</div>` : ""}</div>
    ${rows ? `<div class="xrows"><div class="xrl">Next trains</div>${rows}</div>` : ""}`;
  return { j, html };
}
// the route view: title, card, and (only when the journey's shape changed) the path and the camera
function xRoutePaint() {
  const A = X.from, B = X.to, now = nowMin(), card = document.getElementById("xcard"), xm = document.getElementById("xmap");
  document.getElementById("xt").textContent = `${A} → ${B}`; fitTitle(document.getElementById("xt"));
  document.getElementById("xs").textContent = ""; document.getElementById("xout").style.visibility = "hidden";
  const bar = document.getElementById("xbar"); bar.classList.remove("on"); bar.innerHTML = "";
  const { j, html } = xCardHtml(A, B, now);
  if (card.dataset.k !== html) { card.dataset.k = html; if (card.childNodes.length) morph(card, html); else card.innerHTML = html; }
  card.querySelectorAll("[data-x]").forEach(b => b.onclick = e => { e.stopPropagation(); xFeel("tap"); b.dataset.x === "swap" ? xSwap() : b.dataset.x === "new" ? xReset() : xExit(); });
  card.querySelectorAll("[data-xj]").forEach(r => r.onclick = () => { X.sel = r.dataset.xj; xFeel("tick"); xRoutePaint(); });
  const tk = card.querySelector("[data-xtrip]"); if (tk && j) tk.onclick = () => { xFeel("tap"); openTrip(keepJ(j, A, B)); };
  if (!card.classList.contains("on")) { void card.offsetHeight; card.classList.add("on"); }
  X.shown = true;
  if (!xm.classList.contains("xroute")) { xm.classList.add("xroute"); clearTimeout(X.goneT); X.goneT = setTimeout(() => xRouteOn() && xm.classList.add("xgone"), xCalm() ? 0 : 260); }
  if (!j) return;
  const sig = xSig(j);
  if (sig !== X.sig) { X.sig = sig; xDrawRoute(j, card.offsetHeight); }
}
function xUnroute() {
  const xm = document.getElementById("xmap"), card = document.getElementById("xcard"), g = document.getElementById("xroute"); if (!xm || !g) return;
  if (X.anim) { X.anim.cancel(); X.anim = null; }
  clearTimeout(X.goneT); clearTimeout(X.drawT);
  xm.classList.remove("xroute", "xgone"); g.innerHTML = ""; card.classList.remove("on"); card.innerHTML = ""; card.dataset.k = "";
  X.sig = ""; X.shown = false; X.k = 1; X.cx = X.W / 2; X.cy = X.H / 2;
}
// the journey: real rails per leg in the line's colour, walks dotted; fit above the card; glow draws it start -> end
function xDrawRoute(j, cardH) {
  const F = X.F, g = document.getElementById("xroute"), svg = document.getElementById("xsvg"), calm = xCalm();
  clearTimeout(X.drawT); if (X.anim) { X.anim.cancel(); X.anim = null; }
  const legs = j.legs.map(l => {
    const ll = l.walk ? [COORD(SN(l.from)), COORD(SN(l.to))].filter(Boolean) : railLine(l.stops.map(SN));
    return { walk: !!l.walk, color: l.walk ? "#9a9a9a" : LINE_COLOR[NET.lines[l.train[1]][0]] || "#3ddc97", pts: ll.map(p => F.pr(p)), from: SN(l.from), to: SN(l.to) };
  }).filter(L => L.pts.length > 1);
  if (!legs.length) return;
  const all = []; legs.forEach(L => all.push(...(all.length ? L.pts.slice(1) : L.pts)));
  // marks: both ends, and every change (named)
  const ends = [X.from, X.to], chg = [];
  legs.forEach((L, i) => { if (i) chg.push(L.from); if (i < legs.length - 1) chg.push(L.to); });
  const marks = [...new Set([...ends, ...chg])].map(n => { const c = COORD(n); return c ? { n, end: ends.includes(n), p: F.pr(c) } : null; }).filter(Boolean);
  // camera: the journey's box into the space between the header and the card, room on the right for names
  const xs = all.map(p => p[0]), ys = all.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const labW = Math.max(...marks.map(m => textW(m.n, m.end ? 750 : 600, m.end ? 14 : 12.5))) + 22;
  const top = 118, bottom = Math.max(top + 120, X.H - cardH - 26), padL = 26, padR = Math.min(X.W * .45, labW);
  const aw = X.W - padL - padR, ah = bottom - top;
  const k = Math.max(.6, Math.min(14, aw / Math.max(x1 - x0, 1e-3), ah / Math.max(y1 - y0, 1e-3)));
  const cx = (x0 + x1) / 2 - (padL + aw / 2 - X.W / 2) / k, cy = (y0 + y1) / 2 - (top + ah / 2 - X.H / 2) / k;
  const P = pts => pts.map((q, i) => (i ? "L" : "M") + q[0].toFixed(2) + "," + q[1].toFixed(2)).join("");
  const u = v => (v / k).toFixed(3);
  const glow = legs.map(L => `<path class="xrg" d="${P(L.pts)}" style="stroke:${L.color};stroke-width:${u(12)}"/>`).join("");
  const line = legs.map(L => `<path class="xrl${L.walk ? " walk" : ""}" d="${P(L.pts)}" style="stroke:${L.color};stroke-width:${u(L.walk ? 3 : 4.2)}${L.walk ? `;stroke-dasharray:${u(1)} ${u(6)}` : ""}"/>`).join("");
  const dots = marks.map(m => `<circle class="xrd${m.end ? " end" : ""}" data-n="${m.n === X.from ? "a" : m.n === X.to ? "b" : "c"}" cx="${m.p[0].toFixed(2)}" cy="${m.p[1].toFixed(2)}" r="${u(m.end ? 7 : 4.6)}" style="stroke-width:${u(m.end ? 2.4 : 2)}"/>`).join("");
  // names beside their dot, right unless that would leave the screen; kept apart from each other
  const scr = p => [(p[0] - (cx - X.W / 2 / k)) * k, (p[1] - (cy - X.H / 2 / k)) * k], placed = [], onLine = [];
  for (let i = 0; i + 1 < all.length; i++) { const a = scr(all[i]), b = scr(all[i + 1]), n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
    for (let t = 0; t <= n; t++) onLine.push([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]); }
  const crosses = b => onLine.some(q => q[0] > b[0] - 3 && q[0] < b[2] + 3 && q[1] > b[1] - 3 && q[1] < b[3] + 3);
  const labs = marks.map(m => {
    const fz = m.end ? 14 : 12.5, w = textW(m.n, m.end ? 750 : 600, fz), [sx, sy] = scr(m.p);
    const tries = [[12, 5, "start"], [-12, 5, "end"], [12, -9, "start"], [12, 19, "start"], [-12, -9, "end"], [-12, 19, "end"], [0, -13, "middle"], [0, 24, "middle"]];
    for (const pass of [0, 1]) for (const [dx, dy, anc] of tries) {         // first try: off the line too; then anywhere free
      const bx0 = anc === "start" ? sx + dx : anc === "end" ? sx + dx - w : sx - w / 2, b = [bx0 - 2, sy + dy - fz, bx0 + w + 2, sy + dy + 4];
      if (b[0] < 4 || b[2] > X.W - 4 || b[1] < top - 22 || b[3] > bottom + 18 || placed.some(o => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3]) || (!pass && crosses(b))) continue;
      placed.push(b);
      return `<text class="xrn${m.end ? " end" : ""}" x="${(m.p[0] + (anc === "middle" ? 0 : dx) / k).toFixed(2)}" y="${(m.p[1] + dy / k).toFixed(2)}" text-anchor="${anc}" style="font-size:${u(fz)}px;stroke-width:${u(3)}px">${m.n}</text>`;
    }
    return "";
  }).join("");
  g.innerHTML = `<g class="xrt${calm ? " calm" : ""}">${glow}${line}<path class="xrf" d="${P(all)}" style="stroke-width:${u(3)}"/><path class="xrh g" d="${P(all)}" style="stroke-width:${u(14)}"/><path class="xrh" d="${P(all)}" style="stroke-width:${u(4.5)}"/>${dots}${labs}</g>`;
  const draw = () => {
    if (!xRouteOn() || g.firstChild == null) return;
    if (calm || !g.animate) { g.querySelector(".xrt").classList.add("done"); return; }
    const T = 900, glows = [...g.querySelectorAll(".xrg")], lines = [...g.querySelectorAll(".xrl")], lens = lines.map(p => p.getTotalLength()), tot = lens.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    lines.forEach((p, i) => {
      const L = lens[i], delay = acc / tot * T, dur = Math.max(1, L / tot * T); acc += L;
      if (p.classList.contains("walk")) { p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, delay, fill: "backwards" }); glows[i].animate([{ opacity: 0 }, { opacity: .3 }], { duration: dur, delay, fill: "backwards" }); return; }
      for (const q of [p, glows[i]]) { q.style.strokeDasharray = `${L} ${L}`; q.animate([{ strokeDashoffset: L }, { strokeDashoffset: 0 }], { duration: dur, delay, easing: "linear", fill: "backwards" }); }
    });
    const all = g.querySelectorAll(".xrh"), A = all[0].getTotalLength(), h = 80 / k;
    all.forEach(p => { p.style.strokeDasharray = `${h} ${A + h}`;
      p.animate([{ strokeDashoffset: h, opacity: 1 }, { strokeDashoffset: -A + h * .2, opacity: 1, offset: .92 }, { strokeDashoffset: -A, opacity: 0 }], { duration: T + 160, easing: "linear", fill: "both" }); });
    g.querySelectorAll(".xrd").forEach(c => { const at = c.dataset.n === "a" ? 0 : c.dataset.n === "b" ? T : T * .5;
      c.animate([{ transform: "scale(0)" }, { transform: "scale(1.45)", offset: .6 }, { transform: "scale(1)" }], { duration: 380, delay: at, easing: "ease-out", fill: "backwards" }); });
    g.querySelectorAll(".xrn").forEach(t => t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: T * .7, fill: "backwards" }));
    // afterwards: a soft light keeps running start -> end, then rests
    const f = g.querySelector(".xrf"), fh = 60 / k, ms = Math.max(2600, Math.min(6000, A * k / 220 * 1000));
    f.style.strokeDasharray = `${fh} ${A + fh}`;
    f.animate([{ strokeDashoffset: fh }, { strokeDashoffset: -A, offset: .7 }, { strokeDashoffset: -A }], { duration: ms / .7, delay: T + 400, iterations: Infinity, easing: "ease-in-out" });
  };
  xCamera(k, cx, cy, calm ? 0 : 520, () => { X.drawT = setTimeout(draw, 0); });
}
// move the camera with a CSS transform only (FLIP over a view covering both ends), then settle the real viewBox
function xCamera(k, cx, cy, ms, done) {
  const svg = document.getElementById("xsvg"), v0 = xView(), W = X.W, H = X.H;
  const v1 = [cx - W / 2 / k, cy - H / 2 / k, W / k, H / k];
  const settle = () => { X.k = k; X.cx = cx; X.cy = cy; svg.setAttribute("viewBox", xView().map(v => v.toFixed(2)).join(" ")); if (X.anim) { X.anim.cancel(); X.anim = null; } svg.style.willChange = ""; done && done(); };
  if (!ms || !svg.animate) return settle();
  let ux0 = Math.min(v0[0], v1[0]), uy0 = Math.min(v0[1], v1[1]), ux1 = Math.max(v0[0] + v0[2], v1[0] + v1[2]), uy1 = Math.max(v0[1] + v0[3], v1[1] + v1[3]);
  let uw = ux1 - ux0, uh = uy1 - uy0; if (uw / uh > W / H) { const nh = uw * H / W; uy0 -= (nh - uh) / 2; uh = nh; } else { const nw = uh * W / H; ux0 -= (nw - uw) / 2; uw = nw; }
  const ku = W / uw, T = v => { const kv = W / v[2]; return `translate(${((ux0 - v[0]) * kv).toFixed(2)}px, ${((uy0 - v[1]) * kv).toFixed(2)}px) scale(${(kv / ku).toFixed(5)})`; };
  svg.setAttribute("viewBox", `${ux0.toFixed(2)} ${uy0.toFixed(2)} ${uw.toFixed(2)} ${uh.toFixed(2)}`);
  svg.style.transformOrigin = "0 0"; svg.style.willChange = "transform";
  FPS.touch = Date.now();
  const a = svg.animate([{ transform: T(v0) }, { transform: T(v1) }], { duration: ms, delay: 220, easing: "cubic-bezier(.3,.1,.2,1)", fill: "both" });
  X.anim = a; a.onfinish = () => { if (X.anim === a) settle(); };
}
// called each minute and on GPS fixes while the map is up: only the card's text changes; the drawing stays as it is
function xLive() { if (route().sub === "explore" && xRouteOn() && X.shown) xRoutePaint(); }

// built ahead, when the app has been idle for a moment: opening the map then only shows it
window.requestIdleCallback && setTimeout(() => requestIdleCallback(() => { if (!X.built && !document.hidden) { xBuild(); xPaint(); } }, { timeout: 4000 }), 1800);
