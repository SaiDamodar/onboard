"use strict";
// The whole trip around the train: road route and re-route, learned times, what you're doing (stage), speed, the log, and
// catching up on what happened while the phone was in a pocket. Loaded before index.html's own script and calls into it
// (GEO, TRIP, doorXY, ...) only once that runs. The pure parts live in roadnav.js, learn.js, stage.js and triplog.js.

const jget = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const jset = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const hasNative = f => !!(window.Native && typeof Native[f] === "function");

// ---------- log (docs/TRIP-LOGS.md) ----------
const TLOG = window.makeTripLog ? makeTripLog({ write: hasNative("log") ? l => Native.log(l) : null, get: jget, set: jset, now: () => Date.now() }) : null;
const LOG = (ev, d) => TLOG && TLOG.log(ev, d);
window.addEventListener("error", e => LOG("err", { message: String(e.message), where: `${String(e.filename).split("/").pop()}:${e.lineno}` }));
window.addEventListener("unhandledrejection", e => LOG("err", { message: String(e.reason && e.reason.message || e.reason), where: "promise" }));

// ---------- learned times ----------
const LEARN = window.makeLearn ? makeLearn({ get: jget, set: jset }) : null;
if (LEARN) LEARN.migrate(jget("legs"));                    // times learned by the versions before this one
const usualMin = (leg, fallback) => LEARN ? LEARN.usual(leg, { t: Date.now(), fallback }).min : fallback;
const toLeg = st => st === "Nerul" ? "office>Nerul" : st === "Thane" ? "home>Thane" : "door>" + st, fromLeg = st => st === "Nerul" ? "Nerul>office" : st === "Thane" ? "Thane>home" : st + ">door";      // "home" and "office" here: the door on that side
const walkMins = st => Math.round(usualMin(`${st}>platform`, WALK[st] || 4));

// One trip measured by GPS, start and end both seen: door -> station entrance -> platform, and platform -> door at the other end.
let LEG = Object.assign({ from: null, t: 0, seen: 0 }, jget("legNow"));
// Far over the usual time is dinner, an errand or a queue, not the way there: logged, not learned.
function learnDone(leg, m, pred, km, t) {
  const most = Number.isFinite(pred) ? pred + Math.max(Math.min(12, pred), pred * .6) : Infinity;
  const r = !LEARN ? { kept: false, why: "off" } : m > most ? { kept: false, why: "stopped on the way" } : LEARN.add(leg, m, { t, km });
  LOG("leg", { leg, minutes: m, kept: r.kept, why: r.why });
  if (Number.isFinite(pred)) { LOG("eta", { what: leg, predicted: pred, actual: m }); if (LEARN && r.kept) LEARN.score(leg, pred, m, t); }
}
function learnLeg() {
  const f = fixNow(); if (!f || GEO.last.acc > 150) return;
  const now = GEO.last.t, was = JSON.stringify(LEG), min = t => (now - t) / 60000;
  if (LEG.from && !PAIR.includes(LEG.from)) LEG = { from: null, t: 0, seen: 0 };
  for (const st of PAIR) {
    const door = doorXY(st), atDoorNow = !!door && kmBetween(f, door) < 0.15, atSt = kmBetween(f, stationXY(st)) < 0.25;
    if (atDoorNow) {
      if (LEG.ride && LEG.ride.to === st) {                // the train trip ended at this side: platform -> door is known now
        const m = min(LEG.ride.t); if (m >= 3 && m <= 180) learnDone(fromLeg(st), m - (WALK[st] || 4), LEG.ride.pred - (WALK[st] || 4), kmBetween(door, stationXY(st)) * ROAD_X, now);
      }
      LEG = { from: st, t: 0, seen: now };
    } else if (LEG.from === st && !LEG.t && !LEG.st) {     // just left; or left unseen: no use
      if (now - LEG.seen <= 3 * 60000) { LEG.t = now; LEG.pred = doorRoad(st); } else LEG.from = null;
    }
    if (LEG.from === st && LEG.t && atSt) {
      const m = min(LEG.t);
      if (m >= 3 && m <= 90 && !tooFast(st, m)) learnDone(toLeg(st), m, LEG.pred, kmBetween(door, stationXY(st)) * ROAD_X, now);
      LEG = { from: null, t: 0, seen: 0, st, stT: now };
    }
    // the walk to the platform ends right beside the track, on a fix good enough to tell it from the entrance
    if (LEG.st === st) {
      if (min(LEG.stT) > 30 || (TRIP && TRIP.state === "ride")) LEG.st = null;
      else if (GEO.last.acc <= 50 && kmBetween(f, platformXY(st)) <= 0.09 && min(LEG.stT) >= 1) { learnDone(`${st}>platform`, min(LEG.stT), walkMins(st), null, now); LEG.st = null; }
    }
  }
  if (TRIP && TRIP.state === "done" && TRIP.doneAt && !(LEG.ride && LEG.ride.t === TRIP.doneAt)) LEG.ride = { to: TRIP.to, t: TRIP.doneAt, pred: doorAfter(TRIP.to) };
  if (!isTT()) for (const st of PAIR) { const a = GEO.arrivedAt[st]; if (a && doorXY(st) && !(LEG.ride && LEG.ride.to === st && a - LEG.ride.t < 90 * 60000)) LEG.ride = { to: st, t: a, pred: doorAfter(st) }; }      // the train trip ended here
  if (JSON.stringify(LEG) !== was) jset("legNow", LEG);
}

// ---------- the road: routed on the phone (OpenStreetMap, roads.js), nothing is sent anywhere ----------
const RD = window.makeRoads && window.ROADS ? makeRoads(ROADS) : null;
const NAVS = {};                                            // key -> {r: route or null, km: done, n: re-routes, bad, t}
const DOORKM = {};
function roadRoute(a, b) { try { return RD ? RD.route(a, b) : null; } catch (e) { LOG("err", { message: e.message, where: "route" }); return null; } }
function doorKm(st) {                                       // road length door -> station, for the usual pace
  const d = doorXY(st); if (!d) return null;
  const k = `${st}|${d}`; if (!(k in DOORKM)) { const r = roadRoute(d, stationXY(st)); DOORKM[k] = r ? r.km : kmBetween(d, stationXY(st)) * ROAD_X; }
  return DOORKM[k];
}
function nav(w, target, key) {                              // the route from where you are, followed fix by fix; null: no road data here
  let n = NAVS[key]; const same = n && n.to === String(target);
  const start = (why, count) => {
    const r = roadRoute(w.xy, target);
    n = NAVS[key] = { r, km: 0, n: count, bad: 0, t: w.t, to: String(target) };
    if (r) LOG("route", { to: key, km: r.km, reason: why });
    return r ? n : null;
  };
  if (!same || w.t - n.t > 20 * 60000) return w.acc <= 150 || !same ? start("new", 0) : n.r ? n : null;
  if (w.t <= n.t) return n.r ? n : null;
  if (w.acc > 150) return n.r ? n : null;                   // too rough to judge the road by
  if (!n.r) return w.t - n.t >= 30000 ? start("new", n.n) : null;
  n.t = w.t;
  const p = RD.along(n.r, w.xy, n.km), slack = Math.min(w.acc, 100) / 1000;
  if (p.off <= 0.07 + slack) { n.bad = 0; n.km = p.km; return n; }
  if (++n.bad >= 3 || p.off > 0.4 + slack) return start("reroute", n.n + 1);
  return n;
}
// minutes from w to target. No free service has Mumbai traffic, so your own GPS progress is the traffic: your usual pace on this
// road counts as 4 minutes of evidence, what you did in the last 8 minutes as the rest.
function roadTo(w, target, key) {
  const n = nav(w, target, key), d = kmBetween(w.xy, target), left = n ? Math.max(d, n.r.km - n.km) : d * ROAD_X, x = Math.min(3.5, Math.max(1, left / Math.max(d, 0.05)));
  const st = key.replace("door", ""), usual = key === st ? doorRoad(st) : doorAfter(st) - WALK[st], km = doorKm(st);
  const v0 = km && km > 0.8 ? Math.min(40, Math.max(8, km / Math.max(2, usual - WAIT) * 60)) : ROAD_X / PACE_MIN * 60 * Math.max(1, roadKmh() / 20);
  const doors = [HOME(), OFFICE()].filter(Boolean).map(p => [p.lat, p.lng]);      // within 1 km of a door, standing still is waiting for an auto, not traffic
  const tr = GEO.trail.filter(p => w.t - p.t <= 8 * 60000 && p.t <= w.t && !doors.some(q => kmBetween([p.lat, p.lng], q) < 1));
  let v = v0;
  if (tr.length && w.t - tr[0].t >= 60000) {
    const h = (w.t - tr[0].t) / 3600000, done = Math.max(0, kmBetween([tr[0].lat, tr[0].lng], target) - d) * x;
    v = Math.min(45, Math.max(v0 * .5, (done + v0 * 4 / 60) / (h + 4 / 60)));
  }
  return left / v * 60;
}

// ---------- speed ----------
function speedNow() {                                       // km/h, or null when it isn't known right now
  const f = GEO.last; if (!f || Date.now() - f.t > 10000 || f.acc > 150) return null;
  if (f.speed >= 0) return f.speed * 3.6 < 1.5 ? 0 : f.speed * 3.6;
  const p = GEO.before; if (!p || f.t - p.t < 2000 || f.t - p.t > 30000) return null;
  const km = kmBetween([p.lat, p.lng], [f.lat, f.lng]); return km * 1000 < (f.acc + p.acc) / 2 ? 0 : km / (f.t - p.t) * 3600000;
}
function paintSpeed() {
  const el = document.querySelector("#full .spd"); if (!el) return;
  const v = speedNow(), t = v == null ? "–" : String(Math.round(v)), b = el.querySelector("b"), ring = el.querySelector(".sr1");
  if (b.textContent !== t) {
    const up = b.textContent === "–" || t === "–" || +t >= +b.textContent; b.textContent = t;
    if (!RM.matches && b.animate) b.animate([{ transform: `translateY(${up ? 7 : -7}px)`, opacity: .2 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  el.classList.toggle("old", v == null); el.classList.toggle("zero", !v);
  if (ring) { const pct = v == null ? 0 : Math.min(100, v / (FULL && FULL.road ? 60 : 110) * 100), d = `${pct.toFixed(1)} 100`; if (ring.getAttribute("stroke-dasharray") !== d) ring.setAttribute("stroke-dasharray", d); }
}
const SPD = '<div class="spd" data-lg="mappanel" data-glass-host aria-label="Your speed"><svg class="sring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" class="sr0"/><circle cx="32" cy="32" r="30" class="sr1" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90 32 32)"/></svg><b>–</b><span>km/h</span></div>';
setInterval(() => { if (document.body.classList.contains("map-on")) paintSpeed(); }, 1000);      // goes to a dash by itself when GPS stops

// ---------- what you're doing ----------
let STAGE = null, STAGE_AT = 0;
// the train shakes for a while without footsteps; pacing the platform or a bump doesn't count
const SHAKE = [];
function noteShake(m) {
  const thr = CAL.mv.length >= 10 && CAL.st.length >= 10 ? (median(CAL.mv) + median(CAL.st)) / 2 : 0.35;
  SHAKE.push({ t: m.t || Date.now(), on: m.rms > thr && !(m.steps >= 2) }); while (SHAKE.length && Date.now() - SHAKE[0].t > 40000) SHAKE.shift();
}
const shakingOn = () => { const s = SHAKE.filter(x => Date.now() - x.t <= 30000); return s.length >= 3 && s[s.length - 1].t - s[0].t >= 20000 && s.filter(x => x.on).length >= s.length * .85; };
function trackAt(xy) { onTrack(xy); const s = TRACK.snap({ lat: xy[0], lng: xy[1] }); return { off: s.off, km: s.km, len: TRACK.total }; }
function noteStage() {
  if (!window.makeStage || !isTT()) return;
  if (BACKLOG.length && !REPLAY) return;
  const now = Date.now(); if (now - STAGE_AT < 2000 && now >= STAGE_AT) return; STAGE_AT = now;
  STAGE ||= makeStage(jget("stageNow"), now);
  const f = GEO.last, ok = f && now - f.t < 15000, xy = ok && [f.lat, f.lng], k = ok && trackAt(xy), d = p => p ? kmBetween(xy, p) : null, T = tripNow();
  const r = STAGE.push({ t: now, vib: GEO.vib && now - GEO.vib.t < 8000 ? { rms: GEO.vib.rms, moving: isMoving() } : null, trip: T && { from: T.from, to: T.to, state: T.state },
    gps: ok ? { acc: f.acc, speed: f.speed, dHome: d(doorXY("Thane")), dOffice: d(doorXY("Nerul")), dStn: { Thane: d(stationXY("Thane")), Nerul: d(stationXY("Nerul")) },
      dPf: { Thane: d(platformXY("Thane")), Nerul: d(platformXY("Nerul")) }, trackOff: k.off, trackKm: k.km, trackLen: k.len } : null });
  if (r.changed) { LOG("stage", { from: r.prev, to: r.stage, at_stn: r.at, since: r.since, why: r.why }); jset("stageNow", STAGE.save()); }
  gpsPace();
}
const stageNow = () => STAGE ? STAGE.now(Date.now()) : { stage: "unknown", at: null, since: null };
const atDoorStage = () => ["home", "office"].includes(stageNow().stage);

// ---------- battery, and going on while the app isn't in front ----------
let PACE = 0, FOLLOW_T = 0;
function gpsPace() {                                        // sitting at home or in the office: a fix now and then is enough
  const s = stageNow(), ms = atDoorStage() && Date.now() - s.since > 60000 ? 15000 : 2000;
  if (ms !== PACE && hasNative("gpsRate")) { PACE = ms; Native.gpsRate(ms); }
}
function follow() {                                         // the Android service keeps GPS going in your pocket, only around a trip
  if (BACKLOG.length || !hasNative("trip") || Date.now() - FOLLOW_T < 60000) return; FOLLOW_T = Date.now();
  const { s } = route(); let on = false;
  if (gpsAllowed() && !GEO.denied && isTT() && s) {
    const T = tripNow(), st = stageNow().stage, t = bestTrain(s);
    on = !!(T && T.state !== "done") || (!["home", "office", "unknown"].includes(st)) || !!lastLeg(s) || !!(t && leaveBy(s, t) - nowMin() <= 20);
  }
  else if (gpsAllowed() && !GEO.denied && s) { const L = live(); on = !!L && !L.arrived; }      // any other two stations: while riding
  if (on && hasNative("tripEnds")) Native.tripEnds(JSON.stringify([HOME(), OFFICE()].filter(Boolean).map(p => [p.lat, p.lng])));
  if (on) Native.trip(true); else if (hasNative("tripActive") && Native.tripActive()) Native.trip(false);      // never clears a Stop he tapped himself
}

// What the service recorded is played through the same code as live fixes, with the clock set to when each sample was taken:
// the train you boarded, the times you took and the log come out as if the app had been open.
// A long trip is played in slices so the phone stays responsive; live samples arriving meanwhile wait their turn.
let PENDING = true, REPLAY = false, BACKLOG = [], SLICE_MS = 1500, REPLAYED = { n: 0, from: 0, last: 0 };
document.addEventListener("visibilitychange", () => { if (document.hidden) { PENDING = true; TLOG && TLOG.flush(); } });
function catchUp() {
  if (!PENDING || REPLAY || document.hidden) return; PENDING = false;
  if (!hasNative("drain")) return;
  let list; try { list = JSON.parse(Native.drain()); } catch { return; }
  if (!Array.isArray(list)) return;
  const end = Date.now();
  list = list.filter(x => x && Number.isFinite(x.t) && x.t <= end && end - x.t < 6 * 3600000);
  if (!list.length) return;
  if (!BACKLOG.length) REPLAYED = { n: 0, from: 0, last: 0 };
  BACKLOG = BACKLOG.concat(list).sort((a, b) => a.t - b.t); REPLAYED.from ||= BACKLOG[0].t;
  playBack();
}
function playBack() {
  if (REPLAY || !BACKLOG.length) return;
  const Real = Date, began = Real.now(); let at = began, i = 0;
  class Then extends Real { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }
  REPLAY = true;
  try {
    window.Date = Then;
    for (; i < BACKLOG.length && (i < 50 || Real.now() - began <= SLICE_MS); i++) {
      const x = BACKLOG[i]; at = x.t;
      try {
        if (x.k === "m") window.onMotion({ rms: x.rms, steps: x.steps, t: x.t });
        else { window.onGps({ lat: x.lat, lng: x.lng, acc: x.acc, speed: x.speed, t: x.t }); REPLAYED.n++; }
        if (at - REPLAYED.last >= 15000) { REPLAYED.last = at; const { s } = route(); if (s) { live(); if (isTT()) bestTrain(s); } }
      } catch (e) { LOG("err", { message: e.message, where: "replay" }); }      // one bad sample never costs the rest
    }
  } finally { window.Date = Real; REPLAY = false; BACKLOG = BACKLOG.slice(i); }
  if (BACKLOG.length) { SLICE_MS = 300; setTimeout(playBack, 0); return; }
  SLICE_MS = 1500; LOG("gps", { state: "back", fixes: REPLAYED.n, minutes: (began - REPLAYED.from) / 60000 });
  refresh();
}

// ---------- the road on the map (#Thane/road) ----------
function roadLeg(s, sub = "road") {
  if (!s || !STN[s]) return null;
  const last = lastLeg(s), w = where(), here = w && w.acc <= 1000 ? w.xy : null, to = STN[s].to;
  if (last) { const door = doorXY(last.to); return door && { key: "door" + last.to, target: door, from: here || stationXY(last.to), mins: last.mins, name: pname(last.to), live: !!here }; }
  if (sub === "last") { const door = doorXY(to); return door && { key: "door" + to, target: door, from: stationXY(to), mins: Math.max(1, doorAfter(to) - (WALK[to] || 4)), name: pname(to), live: false }; }      // a look ahead: from the station you get out at
  const target = stationXY(s), door = doorXY(s); if (!target) return null;
  if (!isTT()) {
    const x = xReach(s), near = here && kmBetween(here, target) < 60 && !farFrom(s), way = near && !x.at && !atDoor(s, w), from = way || (near && atDoor(s, w)) ? here : door; if (!from) return null;
    return { key: s, target, from, mins: Math.max(1, x.mins - walkMins(s)), name: `${s} station`, live: !!way && w.fresh, at: way ? "road" : "door", reach: x.mins };
  }
  const g = legNow(s), way = g.mode === "road" && here;
  const from = way ? here : g.mode === "door" && here && atDoor(s, w) ? here : door; if (!from) return null;
  return { key: s, target, from, mins: Math.max(1, g.mins - walkMins(s)), name: `${s} station`, live: !!way, at: g.mode, reach: g.mins };
}
function openRoad() { openSheet("road"); }
// ---------- the three legs: to the station, the train, from the station to the place. Next goes on, Back at the end starts over ----------
const NEXTB = `<button class="nextb press" id="nextb" onclick="nextLeg()"><span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>`;
function cardTrip(s) {                                      // the train on the card, as a trip for the map
  const L = live(); if (L && L.trip.from === s) return L.trip;
  if (STN[s].generic) { const { j } = genericPick(s, nowMin()); return j ? TRIPS[keepJ(j, s, STN[s].to)] : null; }
  const t = bestTrain(s, nowMin()); return t ? TRIPS[keep(t, s, STN[s].to)] : null;
}
function legAfter() {                                       // what the button does now
  const { s, sub } = route(); if (!s) return null;
  const end = sub === "last" || (sub === "road" && FULL && FULL.gkey && FULL.gkey.startsWith("door"));
  if (end) return live() && liveNow() ? "train" : lastLeg(s) ? null : roadLeg(s) ? "road" : "train";
  if (sub === "road") return cardTrip(s) ? "train" : null;
  if (sub === "train") return openTripObj && openTripObj.from === s && openTripObj.to === STN[s].to && roadLeg(s, "last") ? "last" : roadLeg(s) && !liveNow() ? "road" : null;
  return null;
}
function nextBtn() {
  const b = document.getElementById("nextb"); if (!b) return; const to = legAfter(), sub = route().sub, back = !!to && (sub === "last" || to === "road");
  b.style.display = to ? "" : "none"; if (!to) return; const t = back ? "Back" : "Next"; if (b.firstChild.textContent !== t) b.firstChild.textContent = t; b.classList.toggle("back", back); b.dataset.to = to; b.setAttribute("aria-label", back ? "Back to the start" : to === "train" ? "Next: the train" : "Next: from the station");
}
let SWEPT = 0;
function nextLeg() {
  const to = legAfter(), { s } = route(); if (!to || Date.now() - SWEPT < 350) return; SWEPT = Date.now(); window.FEEL && FEEL.select();
  if (to === "train") { openTripObj = cardTrip(s); if (!openTripObj) return; }      // looking ahead is not boarding: the saved ride stays as it is
  if (!RM.matches && document.body.animate) {
    const g = document.createElement("div"); g.className = "sweep"; g.style.setProperty("--sw", to === "train" ? hopColor(geom(s, STN[s].to, timeline(openTripObj)).seg, 1) : "#3d86ff"); document.body.appendChild(g);
    const H = innerHeight, up = to === "road" ? -1 : 1, a = g.animate([{ transform: `translateY(${up > 0 ? H : -H * .5}px)`, opacity: 0 }, { opacity: .8, offset: .35 }, { transform: `translateY(${up > 0 ? -H * .5 : H}px)`, opacity: 0 }], { duration: 620, easing: "cubic-bezier(.4,.1,.3,1)" }); a.onfinish = a.oncancel = () => g.remove();
    document.getElementById("full").animate([{ opacity: 1 }, { opacity: .15, offset: .3 }, { opacity: 1 }], { duration: 520, easing: "ease-out" });
    setTimeout(() => location.replace(`#${s}/${to}`), 130);
  } else location.replace(`#${s}/${to}`);
}
// the train's line draws itself, glowing, when its map opens
function trainDraw(F) {
  const g = document.getElementById("fdraw"); if (!g || RM.matches || !g.animate) return; let wait = 180;
  for (const pc of F.pcs) { const d = pc.path(pc.line), c = hopColor(F.G.seg, pc.a + 1), seg = document.createElementNS("http://www.w3.org/2000/svg", "g");
    seg.innerHTML = `<path d="${d}" stroke="${c}" stroke-opacity=".2" stroke-width="13"/><path d="${d}" stroke="${c}" stroke-opacity=".9" stroke-width="3.6"/><path d="${d}" stroke="#fff" stroke-opacity=".85" stroke-width="1.2"/>`; g.appendChild(seg);
    const L = seg.firstChild.getTotalLength(), T = Math.max(260, 900 * (pc.k1 - pc.k0) / Math.max(.1, F.G.total)); for (const x of seg.children) { x.style.strokeDasharray = `${L} ${L + 40}`; x.animate([{ strokeDashoffset: L + 20 }, { strokeDashoffset: 0 }], { duration: T, delay: wait, easing: "ease-in-out", fill: "backwards" }); } wait += T; }
  g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, delay: wait + 150, fill: "forwards", easing: "ease-in" }).onfinish = () => { g.innerHTML = ""; };
}
let PREVIEW = { k: "", r: null };
// ---------- the moving layer of both maps ----------
// The map is two SVGs: the background (streets, water, rails), drawn once, and on top everything that moves. A frame of
// the flowing light then repaints only the top one. The top one has a part rebuilt by morph() on each update (#dm: stations,
// labels) and a part that is built once and only has transforms, opacity and dash offsets changed (#fx): the route, the
// light on it, your dot. Updates set targets; one requestAnimationFrame loop eases towards them while a map is on screen.
const RM = matchMedia("(prefers-reduced-motion: reduce)");
const MAPSVG = (W, H) => `<svg class="map" id="fsvg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><g id="zoom"><g id="bgl"></g></g></svg>`
  + `<svg class="map mfx" id="fsvg2" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><g id="zoom2"><g id="dyn"><g id="dm"></g><g id="fx"></g></g></g></svg>`;
const PUCK = `<g id="fyou"><circle r="10" class="pulse"/><circle r="12.5" class="pglow"/><g class="hdgw"><path class="hdg" d="M0,-19.5 L6.8,-8.4 Q0,-11.4 -6.8,-8.4Z"/></g><circle r="8.6" class="ring"/><circle r="6" class="here"/></g>`;
const RECICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg>`;
const MFX = { raf: 0, frames: 0, mode: null, key: "", e: {}, g: null, Y: null, draw: null, pop: null, ghost: null, cam: null, C: null, nx: null, a: {} };
const eOut = u => u <= 0 ? 0 : u >= 1 ? 1 : 1 - Math.pow(1 - u, 3);
const eIO = u => u <= 0 ? 0 : u >= 1 ? 1 : u < .5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
const eBack = u => u <= 0 ? 0 : u >= 1 ? 1 : 1 + 2.4 * Math.pow(u - 1, 3) + 1.4 * Math.pow(u - 1, 2);
const mfxOn = () => !!FULL && !!MFX.mode && MFX.key === FULL.key && document.body.classList.contains("map-on") && !document.hidden && !!MFX.e.fx && MFX.e.fx.isConnected;
const mfxBusy = t => !RM.matches || !!(MFX.draw || MFX.pop || MFX.ghost || MFX.cam || (MFX.Y && t - MFX.Y.t0 < MFX.Y.dur));   // reduced motion: frames only for a one-off change
function mfxKick() { if (!MFX.raf && mfxOn() && mfxBusy(performance.now())) MFX.raf = requestAnimationFrame(mfxFrame); }
function mfxFrame(t) {
  MFX.raf = 0; if (!mfxOn()) return;
  MFX.frames++; mfxPaint(t);
  if (mfxBusy(t)) MFX.raf = requestAnimationFrame(mfxFrame);
}
document.addEventListener("visibilitychange", mfxKick);
const mfxA = (el, k, v) => { if (!el) return; const c = el.__a || (el.__a = {}); if (c[k] !== v) { c[k] = v; el.setAttribute(k, v); } };   // only touch what changed
function mfxBind(mode, key) {                // fresh #fx: find its parts once
  const q = s => document.querySelector("#fx " + s);
  MFX.mode = mode; MFX.key = key; MFX.Y = null; MFX.draw = MFX.pop = MFX.ghost = MFX.cam = null; MFX.t0 = performance.now();
  MFX.e = { fx: document.getElementById("fx"), ahead: q("#fahead"), spec: q(".wsp"), trav: q(".travelled"), flow: q(".flow:not(.fw)") || q(".tflow:not(.fw)"), fw: q(".fw"),
    head: q("#fhead"), end: q("#fend"), pop: q("#fpop"), ghost: q("#fghost"), you: q("#fyou"), hdg: q(".hdgw"), pulse: q(".pulse"), nx: q("#fnext"), nxr: q(".nxr"), z1: document.getElementById("zoom"), z2: document.getElementById("zoom2") };
  if (MFX.e.you) MFX.e.you.remove();        // your dot is in the page only while it's shown (tests look for .here)
  if (MFX.e.nx) MFX.e.nx.remove();
}
// The background is thousands of lines: while the map moves, the picture already drawn is moved (the GPU does it, no line is drawn again);
// it is drawn sharp at its new place when the map has been still for a moment.
function mfxZoom(now) {
  const e = MFX.e, t = z => `translate(${z.x} ${z.y}) scale(${z.k})`, svg = e.z1 && e.z1.ownerSVGElement; mfxA(e.z2, "transform", t(ZV)); if (!svg) return;
  const b = svg.__b || (svg.__b = { k: 1, x: 0, y: 0 }), bake = () => { clearTimeout(svg.__t); svg.__t = 0; Object.assign(b, { k: ZV.k, x: ZV.x, y: ZV.y }); mfxA(e.z1, "transform", t(b)); svg.style.transform = ""; svg.style.willChange = ""; };
  if (b.k === ZV.k && b.x === ZV.x && b.y === ZV.y) { if (svg.style.transform) bake(); return; }
  if (now) return bake();
  const q = ZV.k / b.k; svg.style.willChange = "transform"; svg.style.transform = `translate(${(ZV.x - b.x * q).toFixed(2)}px, ${(ZV.y - b.y * q).toFixed(2)}px) scale(${q.toFixed(5)})`;
  clearTimeout(svg.__t); svg.__t = setTimeout(() => { if (svg.isConnected) bake(); }, 160);
}
// your dot glides to each new fix: along the road (by km) on the road map, in a straight line otherwise
function mfxGlide(kind, v, ang) {
  const now = performance.now(), Y = MFX.Y, cur = Y && mfxCur(now);
  const far = !Y || Y.kind !== kind || (kind === "km" ? Math.abs(v - Y.b) > 0.6 : Math.hypot(v[0] - Y.b[0], v[1] - Y.b[1]) > 160);
  if (far) { MFX.Y = { kind, a: v, b: v, t0: now, dur: 0, aa: ang, ab: ang }; return; }
  const same = kind === "km" ? v === Y.b : v[0] === Y.b[0] && v[1] === Y.b[1];
  if (same && ang === Y.ab) return;
  MFX.Y = { kind, a: cur.v, b: v, t0: now, dur: RM.matches ? 0 : 1000, aa: cur.ang, ab: ang };
}
function mfxCur(t) {
  const Y = MFX.Y, u = Y.dur ? eIO((t - Y.t0) / Y.dur) : 1;
  const v = Y.kind === "km" ? Y.a + (Y.b - Y.a) * u : [Y.a[0] + (Y.b[0] - Y.a[0]) * u, Y.a[1] + (Y.b[1] - Y.a[1]) * u];
  let ang = Y.ab; if (Y.aa != null && Y.ab != null) { let d = ((Y.ab - Y.aa + 540) % 360) - 180; ang = Y.aa + d * u; }
  return { v, ang };
}
function mfxPuck(x, y, ang, k, t) {
  const e = MFX.e; if (!e.you) return;
  if (!e.you.isConnected) e.fx.appendChild(e.you);
  mfxA(e.you, "transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${(1 / k).toFixed(4)})`);
  mfxA(e.hdg, "display", ang == null ? "none" : "inline"); if (ang != null) mfxA(e.hdg, "transform", `rotate(${ang.toFixed(1)})`);
  const ph = RM.matches ? .4 : ((t - MFX.t0) % 2200) / 2200;
  mfxA(e.pulse, "r", (9 + 13 * eOut(ph)).toFixed(1)); mfxA(e.pulse, "opacity", (RM.matches ? .12 : .34 * (1 - ph)).toFixed(3));
}
// the camera: k, and the map point under the screen's middle, eased; zoom eases on a log scale so it feels even
function mfxCamTo(v, dur) {
  const C = MFX.C, W = FULL.W, H = FULL.H, mid = z => [(W / 2 - z.x) / z.k, (H / 2 - z.y) / z.k];
  if (RM.matches || !dur) { Object.assign(ZV, v); Object.assign(C, v); MFX.cam = null; mfxZoom(); return; }
  MFX.cam = { a: { k: ZV.k, m: mid(ZV) }, b: { k: v.k, m: mid(v) }, t0: performance.now(), dur };
}
function mfxCamStep(t) {
  const c = MFX.cam, u = eIO((t - c.t0) / c.dur), W = FULL.W, H = FULL.H;
  const k = Math.exp(Math.log(c.a.k) + (Math.log(c.b.k) - Math.log(c.a.k)) * u), mx = c.a.m[0] + (c.b.m[0] - c.a.m[0]) * u, my = c.a.m[1] + (c.b.m[1] - c.a.m[1]) * u;
  Object.assign(ZV, { k, x: W / 2 - mx * k, y: H / 2 - my * k }); Object.assign(MFX.C, { k: ZV.k, x: ZV.x, y: ZV.y });
  if (u >= 1) MFX.cam = null;
  mfxZoom();
}
function followView(p) {          // close in on you, a little below the middle so more of the road ahead shows
  const W = FULL.W, H = FULL.H, k = 2.4;
  let x = W / 2 - p[0] * k, y = H * .56 - p[1] * k;
  x = Math.min(W * .3, Math.max(W - W * k - W * .3, x)); y = Math.min(H * .3, Math.max(H - H * k - H * .3, y));
  return { k, x, y };
}
function recShow(on) { const b = document.getElementById("rec"); if (b) b.classList.toggle("on", on); }
function mfxPaint(t) {
  if (MFX.cam) mfxCamStep(t);
  if (MFX.mode === "road") roadPaint(t); else trainPaint(t);
}

// ---------- the road on the map: geometry ----------
function roadGeom(F, r) {          // the route in map units (before zoom), with the length run so far at each point
  const P = r.pts.map(F.pr), U = [0];
  for (let i = 1; i < P.length; i++) U.push(U[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  return { P, U, L: U[U.length - 1], ck: r.ck };
}
function uAtKm(G, km) {
  const ck = G.ck, n = ck.length; if (km <= ck[0]) return 0; if (km >= ck[n - 1]) return G.L;
  let i = 1; while (i < n - 1 && ck[i] < km) i++;
  return G.U[i - 1] + (km - ck[i - 1]) / ((ck[i] - ck[i - 1]) || 1) * (G.U[i] - G.U[i - 1]);
}
function ptAtU(G, u) {             // point at that length along, and the way the road runs there (degrees, 0 = up the screen)
  const P = G.P, U = G.U; let i = 1; while (i < P.length - 1 && U[i] < u) i++;
  const f = Math.max(0, Math.min(1, (u - U[i - 1]) / ((U[i] - U[i - 1]) || 1))), a = P[i - 1], b = P[i];
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI];
}

// ---------- the road on the map (#Thane/road) ----------
function drawRoad() {
  const { s, sub } = route(), L = s && live();
  if (sub === "road" && L && L.trip.from === s && !L.arrived && !L.waiting) { openTripObj = L.trip; history.replaceState(null, "", `#${s}/train`); return syncSheet(); }      // you're on the train: its map
  const g = s && roadLeg(s, sub); if (!g) { history.replaceState(null, "", "#" + (s || "")); return syncSheet(); }
  let r, km = 0, n = 0;
  if (g.live) { const x = nav({ xy: g.from, acc: GEO.last.acc, t: GEO.last.t }, g.target, g.key); if (x) { r = x.r; km = x.km; n = x.n; } }
  else { const k = `${g.from}|${g.target}`; if (PREVIEW.k !== k) PREVIEW = { k, r: roadRoute(g.from, g.target) }; r = PREVIEW.r; }
  const straight = !r;
  if (straight) r = { pts: [g.from, g.target], ck: [0, kmBetween(g.from, g.target)], km: kmBetween(g.from, g.target) };
  const W = innerWidth, H = innerHeight, el = document.getElementById("full"), now = nowMin();
  const key = `road|${g.key}|${straight ? "straight" : `${r.pts[0]}|${n}`}|${W}x${H}`;
  if (!FULL || FULL.key !== key) {
    const prev = FULL && FULL.road && FULL.gkey === g.key && FULL.W === W && FULL.H === H ? FULL : null;      // same trip, redrawn: no show again
    const old = prev && prev.live && g.live && !prev.straight && !straight ? prev.r.pts : null;      // a re-route: the old line fades out while the new one draws in
    Object.assign(ZV, { k: 1, x: 0, y: 0 });
    el.innerHTML = MAPSVG(W, H) + `<div class="fhead"><div><div class="ft"></div><div class="fs" id="fsub"></div></div><div class="fbtns"><div class="nar" id="north" title="North"><svg viewBox="0 0 38 38" width="38" height="38"><path d="M19,7 l6,15 h-12z"/><text x="19" y="32" text-anchor="middle">N</text></svg></div><button class="x" data-lg="mapbtn" data-glass-host onclick="closeSheet()">✕</button></div></div>
      <div class="rnote" id="rnote">New route</div><button class="rec" id="rec" data-lg="mapbtn" data-glass-host aria-label="Back to you">${RECICON}</button>${SPD}<div class="rfoot glass" id="rfoot" data-lg="mappanel" data-glass-host></div>${NEXTB}`;
    el.querySelector(".ft").textContent = `To ${g.name}`; fitTitle(el.querySelector(".ft"));
    const hh = el.querySelector(".fhead").offsetHeight - 8, F = frame(r.pts, W, hh + 40, H - hh - 40 - 196, 12);
    const vis = l => l.some(q => { const [x, y] = F.pr(q); return x > -W * .3 && x < W * 1.3 && y > -40 && y < H + 40; });
    const layer = (src, k, cls) => src && src[k] ? `<path d="${src[k].filter(vis).map(F.path).join("")}" class="${cls}"/>` : "";
    const rail = window.LINES ? `<path d="${Object.values(LINES.seg).filter(vis).map(F.path).join("")}" class="rail"/>` : "";
    FULL = { key, gkey: g.key, road: true, W, H, pr: F.pr, path: F.path, rot: F.rot };
    document.getElementById("bgl").innerHTML = `<rect x="${-W}" y="${-H}" width="${3 * W}" height="${3 * H}" fill="#000"/>` + layer(window.LINES && LINES.bg, "water", "water") + layer(window.LINES && LINES.bg, "road", "road")
      + (RD ? `<path d="${RD.lines(r.pts[0], 3).filter(vis).map(F.path).join("")}" class="road"/>` : "") + layer(MAP.bg, "water", "water") + layer(MAP.bg, "street", "street") + layer(MAP.bg, "road", "road") + rail;
    const d = F.path(r.pts), nm = document.createElement("i"); nm.textContent = g.name;
    const fx = document.getElementById("fx"); fx.classList.toggle("straight", straight);
    fx.innerHTML = `<path id="fghost" class="ghost" d="${old && !RM.matches ? F.path(old) : ""}"/><g id="fahead"><path class="wg2" d="${d}"/><path class="wg1" d="${d}"/><path class="way${straight ? " guess" : ""}" d="${d}"/><path class="wco" d="${d}"/><path class="whi" d="${d}"/><path class="wsp" d="${d}"/></g>`
      + `<path class="flow fw" d="${d}"/><path class="flow" d="${d}"/><path class="travelled" d="${d}"/><g id="fhead"><circle r="12" class="lh2"/><circle r="4.2" class="lh"/></g>`
      + `<g id="fend"><g id="fpop"><circle r="7" class="st end"/><text y="24" text-anchor="middle" style="font-size:14px" class="nm halo end">${nm.innerHTML}</text></g></g>` + PUCK;
    mfxBind("road", key); MFX.g = roadGeom(F, r);
    MFX.C = { k: 1, x: 0, y: 0, user: false, mode: "fit", hold: 0 };
    if (!(prev && !old) && !RM.matches) MFX.draw = { t0: performance.now() + 120, dur: 900 };      // opening, or a new route: it draws itself
    if (old) {
      MFX.ghost = RM.matches ? null : { t0: performance.now() }; MFX.C.hold = performance.now() + 1700;
      const rn = document.getElementById("rnote"); rn.style.top = hh + 10 + "px";
      if (rn.animate) rn.animate([{ opacity: 0, transform: "translate(-50%,-6px)" }, { opacity: 1, transform: "translate(-50%,0)", offset: .12 }, { opacity: 1, transform: "translate(-50%,0)", offset: .85 }, { opacity: 0, transform: "translate(-50%,0)" }], { duration: RM.matches ? 1 : 2600, easing: "ease-out" });
    }
    document.getElementById("rec").onclick = () => {
      window.FEEL && FEEL.tick(); const C = MFX.C; C.user = false; recShow(false);
      const Y = MFX.Y, p = Y && Y.kind === "km" && FULL.moving ? ptAtU(MFX.g, uAtKm(MFX.g, Y.b)) : null;
      if (p) { C.mode = "follow"; mfxCamTo(followView(p), 900); } else { C.mode = "fit"; mfxCamTo({ k: 1, x: 0, y: 0 }, 800); }
      mfxKick();
    };
    bindZoom();
    document.getElementById("fsvg").addEventListener("pointerdown", () => { MFX.cam = null; });     // his finger wins over the camera
  }
  const sp = speedNow();
  Object.assign(FULL, { r, km, straight, live: g.live, moving: g.live && !straight && sp != null && sp >= 3, you: g.live || !!where() ? (where() ? where().xy : null) : null, name: g.name });
  const left = Math.max(0, straight ? r.km * ROAD_X : r.km - km), set = (id, h) => {
    const x = document.getElementById(id); if (x.dataset.k === h) return; const was = x.dataset.k != null; x.dataset.k = h; x.innerHTML = h;
    if (was && !RM.matches && x.animate) x.animate([{ opacity: .35, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" });
  };
  const foot = o => set("rfoot", `<div class="meta">${metaIn(o)}</div>`);
  set("fsub", `${left < 0.95 ? `${Math.max(10, Math.round(left * 100) * 10)} m` : `${left.toFixed(1)} km`}<i></i>${g.mins} min${straight ? "<i></i>straight line" : ""}`);
  const gen = !isTT() && !g.key.startsWith("door") ? genericPick(s, now) : null;
  if (g.key.startsWith("door")) { const P = g.live ? null : planOf(s), end = P ? P.end : now + g.mins; foot({ at: [["door", end, `There by ${fmt(end)}`]] }); }
  else if (gen) foot(!gen.j ? { a: "No trains left" } : g.live ? { at: [["reach", now + g.mins, `Station by ${fmt(now + g.mins)}`]], i: [["train", hm(gen.j.dep).t, `Train at ${fmt(gen.j.dep)}`]] } : { a: hintTxt(gen.r, gen.j.beAt - gen.r - now, gen.j.beAt - now, gen.j.dep - now, gen.j.beAt, atStationNow(s)), i: [["train", hm(gen.j.dep).t, `Train at ${fmt(gen.j.dep)}`]] });
  else { const t = bestTrain(s, now), at = t && ["train", hm(t.dep).t, `Train at ${fmt(t.dep)}`]; if (!t) foot({ a: "No trains left" }); else { const h = tripHint(s, t, g.reach, now), crowd = isThru(s, t) ? ["crowd", "", CROWD[2]] : null;
    foot(g.live ? { at: [["reach", now + g.mins, `Station by ${fmt(now + g.mins)}`]], i: [at, crowd], p: h.p } : { a: h.a, i: [at, crowd], p: h.p && h.p[1] === "late" ? h.p : null }); } }
  roadDyn(); paintSpeed(); nextBtn();
}
// on each update and each pinch: set where things should be; the loop eases there
function roadDyn() {
  const F = FULL; if (MFX.mode !== "road" || MFX.key !== F.key) return;
  const C = MFX.C, G = MFX.g, now = performance.now();
  if (!MFX.cam && (ZV.k !== C.k || ZV.x !== C.x || ZV.y !== C.y)) { Object.assign(C, { k: ZV.k, x: ZV.x, y: ZV.y, user: true }); recShow(true); }   // he moved the map himself
  const snap = F.live && !F.straight;
  if (snap) mfxGlide("km", F.km, null); else if (F.you) mfxGlide("xy", F.pr(F.you), null); else MFX.Y = null;
  if (snap && F.moving && !C.user && now >= C.hold) {
    const p = ptAtU(G, uAtKm(G, F.km)), sx = ZV.x + p[0] * ZV.k, sy = ZV.y + p[1] * ZV.k;
    if (C.mode !== "follow") { C.mode = "follow"; mfxCamTo(followView(p), 1300); }
    else if (!MFX.cam && (Math.abs(sx - F.W / 2) > 60 || Math.abs(sy - F.H * .56) > 90)) mfxCamTo(followView(p), 1000);
  }
  if (!MFX.cam) mfxZoom();
  const na = document.getElementById("north"); if (na) na.style.transform = `rotate(${(F.rot * 180 / Math.PI).toFixed(1)}deg)`;
  mfxPaint(now); mfxKick();
}
function roadPaint(t) {
  const F = FULL, e = MFX.e, G = MFX.g, k = ZV.k, Y = MFX.Y;
  let dr = 1;
  if (MFX.draw) { dr = t < MFX.draw.t0 ? 0 : eIO((t - MFX.draw.t0) / MFX.draw.dur); if (dr >= 1) { MFX.draw = null; MFX.pop = { t0: t }; window.FEEL && FEEL.select(); } }
  const cur = Y && mfxCur(t), km = Y && Y.kind === "km" ? cur.v : 0, s = Y && Y.kind === "km" ? uAtKm(G, km) : 0, vis = Math.max(0, G.L - s) * dr;
  if (!F.straight) { mfxA(e.ahead, "stroke-dasharray", `${(vis * k).toFixed(1)} 100000`); mfxA(e.ahead, "stroke-dashoffset", (-s * k).toFixed(1)); }
  mfxA(e.spec, "transform", `translate(${(-1.1 / k).toFixed(2)} ${(-1.2 / k).toFixed(2)})`);
  const drv = s * k > 1; mfxA(e.trav, "display", drv ? "inline" : "none"); if (drv) mfxA(e.trav, "stroke-dasharray", `${(s * k).toFixed(1)} 100000`);
  const flow = dr >= 1 && !F.straight && !RM.matches;
  mfxA(e.flow, "display", flow ? "inline" : "none"); mfxA(e.fw, "display", flow ? "inline" : "none");
  if (flow) {
    const o = -(((t - MFX.t0) / 1000 * 110) % 180), fade = MFX.pop ? Math.min(1, (t - MFX.pop.t0) / 500) : 1;
    mfxA(e.fw, "stroke-dashoffset", o.toFixed(1)); mfxA(e.flow, "stroke-dashoffset", (o - 40).toFixed(1));
    mfxA(e.fw, "opacity", fade.toFixed(2)); mfxA(e.flow, "opacity", fade.toFixed(2));
  }
  if (dr < 1 && dr > 0 && !F.straight) { const p = ptAtU(G, s + vis); mfxA(e.head, "display", "inline"); mfxA(e.head, "transform", `translate(${p[0].toFixed(1)} ${p[1].toFixed(1)}) scale(${(1 / k).toFixed(4)})`); }
  else mfxA(e.head, "display", "none");
  const end = G.P[G.P.length - 1];
  let sc = 1; if (MFX.draw) sc = 0; else if (MFX.pop) { const u = (t - MFX.pop.t0) / 480; sc = eBack(u); if (u >= 1) MFX.pop = null; }
  mfxA(e.end, "transform", `translate(${end[0].toFixed(1)} ${end[1].toFixed(1)}) scale(${(1 / k).toFixed(4)})`); mfxA(e.pop, "transform", `scale(${sc.toFixed(3)})`); mfxA(e.pop, "opacity", Math.min(1, sc * 1.5).toFixed(2));
  if (MFX.ghost) { const o = 1 - (t - MFX.ghost.t0) / 700; mfxA(e.ghost, "opacity", Math.max(0, o).toFixed(2)); if (o <= 0) { MFX.ghost = null; mfxA(e.ghost, "d", ""); } }
  if (Y) {
    if (Y.kind === "km") { const p = ptAtU(G, s), a = ptAtU(G, Math.max(0, s - 6)), b = ptAtU(G, Math.min(G.L, s + 16));      // heading over a few metres, not one tiny segment
      mfxPuck(p[0], p[1], Math.hypot(b[0] - a[0], b[1] - a[1]) > 1 ? Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI : p[2], k, t); }
    else mfxPuck(cur.v[0], cur.v[1], null, k, t);
  } else if (e.you && e.you.isConnected) e.you.remove();
}
// the train map (drawDyn sets the targets): light flowing along the part already travelled, the train gliding, the next stop breathing
function trainPaint(t) {
  const e = MFX.e, k = ZV.k, Y = MFX.Y, fl = !RM.matches && !!MFX.a.flow;
  mfxA(e.flow, "display", fl ? "inline" : "none"); mfxA(e.fw, "display", fl ? "inline" : "none");
  if (fl) { const o = -(((t - MFX.t0) / 1000 * 70) % 128); mfxA(e.fw, "stroke-dashoffset", o.toFixed(1)); mfxA(e.flow, "stroke-dashoffset", (o - 26).toFixed(1)); }
  if (MFX.nx && e.nx) {
    if (!e.nx.isConnected) e.fx.insertBefore(e.nx, e.fx.firstChild);
    const ph = RM.matches ? .5 : .5 - .5 * Math.cos((t - MFX.t0) / 1600 * Math.PI);
    mfxA(e.nx, "transform", `translate(${MFX.nx[0].toFixed(1)} ${MFX.nx[1].toFixed(1)}) scale(${(1 / k).toFixed(4)})`);
    mfxA(e.nxr, "r", (8 + 3 * ph).toFixed(2)); mfxA(e.nxr, "opacity", (.75 - .45 * ph).toFixed(2));
  } else if (e.nx && e.nx.isConnected) e.nx.remove();
  if (Y) { const c = mfxCur(t); mfxPuck(c.v[0], c.v[1], c.ang, k, t); } else if (e.you && e.you.isConnected) e.you.remove();
}
