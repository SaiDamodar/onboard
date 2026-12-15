"use strict";
// Wake-up on the train. The alarm itself is native (android Wake.java + WakeLogic.java), because when it matters he is
// asleep with the screen off and this page is frozen. The page only arms it, while it can see the ride:
//   Native.wake(JSON {id, to, at, dep, leadMin, line: [[lat, lng, scheduled min before arrival], ...], cab})
//   Native.wake("")   the ride is over: disarm.     Native.wakeStop(): any touch / opening the app silences it.
//   Native.wakeState() {armed, id, to, due, rang, ringing, booked}
// Into Nerul it rings 1 min after Juinagar (about 3 min out) and the Rapido pill shows at the same moment; into Thane and
// anywhere else, 2 min out. Loaded after trip.js, before index.html's own script; it hooks render() once that exists.

const WAKE = { key: "", t: 0, on: null, lines: {}, cleared: false };
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const wakeId = trip => `${trip.t.num}@${absMin(trip.t.dep)}|${trip.from}>${trip.to}`;

// minutes before arrival: into Nerul, 1 min after Juinagar (by the timetable); else 2
// Settings: the alarm on or off, and how many minutes before the station it rings ("auto": the rule below)
const WAKE_MINS = ["auto", 2, 3, 5, 10];
const wakeOn = () => localStorage.getItem("wake") !== "off", wakeMin = () => { const v = +localStorage.getItem("wakeMin"); return WAKE_MINS.includes(v) ? v : 0; };
function wakeLeadOf(L) {
  if (wakeMin()) return wakeMin();
  const pts = L.pts, dest = pts[pts.length - 1];
  if (L.trip.to !== "Nerul") return 2;
  const j = pts.find(p => p.name === "Juinagar");
  return j ? clampN(dest.at - (j.at + 1), 2, 6) : RAPIDO_SOON;
}
// the track with the scheduled minutes left at each point, thinned to one point every ~250 m
function wakeLine(trip) {
  const id = wakeId(trip);
  if (!WAKE.lines[id]) {
    const G = geom(trip.from, trip.to, timeline(trip)), seg = G.seg, end = seg[seg.length - 1].at, out = [];
    let last = -1;
    for (let i = 0; i < G.line.length; i++) {
      const km = G.ck[i];
      if (i && i < G.line.length - 1 && km - last < 0.25) continue;
      last = km;
      out.push([+G.line[i][0].toFixed(5), +G.line[i][1].toFixed(5), +Math.max(0, end - schedAt(seg, km)).toFixed(2)]);
    }
    WAKE.lines = { [id]: out };
  }
  return WAKE.lines[id];
}
function wakePlan(L) {
  const trip = L.trip, pts = L.pts, m0 = midnight();
  const plan = { id: wakeId(trip), to: trip.to, at: Math.round(m0 + L.eta * 60000), dep: Math.round(m0 + pts[0].at * 60000), leadMin: wakeLeadOf(L), line: wakeLine(trip) };
  if (cabAt(trip.to) && canCab()) plan.cab = cabLink("in:" + trip.to);
  return plan;
}
// arm, refresh (the delay moved by 30 s or more, or once a minute), or disarm
function wakeSync() {
  if (!hasNative("wake") || REPLAY) return;
  let L = null; try { L = route().s ? live() : null; } catch { L = null; }
  if (!wakeOn()) { if (WAKE.on || !WAKE.cleared) { Native.wake(""); LOG("wake", { state: "off" }); } WAKE.on = null; WAKE.key = ""; WAKE.cleared = true; return; }
  if (L && !L.arrived && L.trip && L.pts && L.pts.length > 1) {
    const plan = wakePlan(L), key = `${plan.id}|${plan.leadMin}|${Math.round(plan.at / 30000)}`;
    if (key !== WAKE.key || Date.now() - WAKE.t > 60000) { Native.wake(JSON.stringify(plan)); WAKE.key = key; WAKE.t = Date.now(); LOG("wake", { state: "armed", train: L.trip.t.num, to: plan.to, lead: plan.leadMin }); }
    WAKE.on = plan; WAKE.cleared = false;
    return;
  }
  const T = tripNow();
  if ((L && L.arrived) || !T || T.state === "done") {
    if (WAKE.on || !WAKE.cleared) { Native.wake(""); if (WAKE.on) LOG("wake", { state: "off" }); }
    WAKE.on = null; WAKE.key = ""; WAKE.cleared = true;
  }
}
function wakeState() { try { return hasNative("wakeState") ? JSON.parse(Native.wakeState()) : {}; } catch { return {}; } }
// "Wake-up at 10:13" under the countdown on the ride card, while armed and before it rang
function wakeLineOnCard() {
  const st = document.getElementById("stage"); if (!st) return;
  const old = st.querySelector(".wakeat"), p = WAKE.on;
  let html = "";
  if (p) {
    const s = wakeState(), L = live();
    const here = L && L.trip.from === route().s && !L.arrived;
    if (here && !(s.id === p.id && s.rang)) html = `Wake-up at <b>${fmt(((s.id === p.id && s.due) || p.at - p.leadMin * 60000) / 60000 - midnight() / 60000)}</b>`;
  }
  if (!html) { if (old) old.remove(); return; }
  if (old) { if (old.innerHTML !== html) old.innerHTML = html; return; }
  const hint = st.querySelector(".hint"); if (!hint) return;
  const d = document.createElement("div"); d.className = "hint wakeat"; d.innerHTML = html; hint.after(d);
}
// (the "Wake-up at" line is gone from the card: too much text)
function wakeAfterRender() { try { wakeSync(); } catch (e) { LOG("err", { message: e.message, where: "wake" }); } }

// the Rapido pill: gone once booked on this ride (tapped it and Rapido took over the screen), or is at the door
let CAB_TAP = null;
function cabDone(L) {
  const b = jget("cabBooked");
  if (b && L && b.id === wakeId(L.trip)) return true;
  const s = wakeState(); if (s.booked && L && s.booked === wakeId(L.trip)) return true;
  try { return reallyAtDoor(L ? L.trip.to : offSt(), where()); } catch { return false; }
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest(".rpill"); if (!b || !b.dataset.cab.startsWith("in:")) return;
  try { const L = live(); CAB_TAP = L ? { id: wakeId(L.trip), t: Date.now() } : null; } catch { CAB_TAP = null; }
}, true);
document.addEventListener("visibilitychange", () => { if (document.hidden && CAB_TAP && Date.now() - CAB_TAP.t < 15000) { jset("cabBooked", CAB_TAP); CAB_TAP = null; } });

// any touch, or the app coming to the front: the alarm stops
document.addEventListener("pointerdown", () => { if (hasNative("wakeStop")) Native.wakeStop(); }, true);
document.addEventListener("visibilitychange", () => { if (!document.hidden && hasNative("wakeStop")) Native.wakeStop(); });

// hook render() (declared by index.html's script, which runs before DOMContentLoaded)
document.addEventListener("DOMContentLoaded", () => {
  if (typeof window.render !== "function" || window.render.__wake) return;
  const r0 = window.render;
  window.render = function () { const out = r0.apply(this, arguments); if (!REPLAY && !BACKLOG.length) wakeAfterRender(); return out; };
  window.render.__wake = true;
  wakeAfterRender();
});
