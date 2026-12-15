// Exit guide: in the last ~5 minutes of the ride (and until you leave the platform), which side of the train to get out on,
// with three flowing brackets that point there from the compass when the compass can be trusted.
//
// ---------- the facts, and how they were checked (2026-12-15) ----------
// Thane -> Nerul, arriving at Nerul
//   Direction of travel: due south, ~182 deg. Checked on the app's own track (MAP.track["Thane-Nerul"], last 1.8 km:
//   bearings 180.0, 184.0, 182.5) and on OpenStreetMap (Trans-Harbour Line ways at Nerul run 183/194 deg southbound).
//   East side = LEFT when facing forwards (heading south, east is on your left). East exit is therefore ~92 deg.
//   Platform and doors from the timetable (web/data.js, TT.TN): 69 of 71 Thane->Nerul/Panvel trains stop at Nerul
//   platform 1 with door side "B" (both); 2 have no platform. OSM agrees: platform "1" is the easternmost one at Nerul
//   (east of the Trans-Harbour track), next to NERUL_EAST [19.0331, 73.019]. Sure: data, app track and OSM all agree.
// Nerul -> Thane, arriving at Thane
//   Every train in TT.NT ends at Thane (37 from Panvel, 34 from Nerul), all on platform "9|10" with NO door side in the
//   data. OSM: one island platform "9/10A" with Trans-Harbour tracks on both sides (plus a "10A1"), so a train on 9 opens
//   on one side and on 10 on the other. Doors at Thane are NOT settled: the screen says "doors may open either side".
//   Direction of travel arriving: ~251 deg (west-south-west). OSM Trans-Harbour ways into 9/10 run 246-251 deg; the app
//   track leaves Thane at 67-76 deg (the same line the other way).
//   The exit side follows home (factsFor): home north-west of the line = Thane West, the default. OSM: platform 1 (the Thane West side)
//   lies 52-83 m to the north-north-west of the Trans-Harbour platforms; the footbridges from 9/10 run that way.
//   West side = RIGHT when facing forwards. Walk direction for the west exit: ~341 deg (NNW), over the bridge.
// Checked by a one-off Overpass (OpenStreetMap) query of platforms, rails and footways around both stations, plus node
// scripts over data.js and map.js. Only a real ride can prove the compass part (see the report in the commit).
(function (root) {
  "use strict";
  const W180 = a => ((a % 360) + 540) % 360 - 180;           // -180..180
  const N360 = a => ((a % 360) + 360) % 360;

  const FACTS = {
    Nerul: { from: "Thane", exit: "East", side: "left", travel: 182, doors: "Doors open on both sides at platform 1" },
    Thane: { from: "Nerul", exit: "West", side: "right", travel: 251, doors: "Platform 9 or 10: doors may open either side. Then the bridge, west." },
  };
  // Thane has both sides; the one towards home wins (West for this build's home). Home on the east: the east side.
  const NERUL = [19.0336, 73.0181], THANE = [19.186, 72.976], THANE_EAST = { exit: "East", side: "left", doors: "Platform 9 or 10: doors may open either side. East exit." };
  function factsFor(st, home) {
    const f = FACTS[st];
    if (f && st === "Nerul" && home && Math.hypot(home[0] - NERUL[0], home[1] - NERUL[1]) < 0.12 && home[1] < NERUL[1]) return Object.assign({}, f, { exit: "West", side: "right" });      // the door on that side is west of the line
    if (!f || st !== "Thane" || !home) return f;
    const dE = (home[1] - THANE[1]) * Math.cos(THANE[0] * Math.PI / 180), dN = home[0] - THANE[0];
    const rel = W180(Math.atan2(dE, dN) * 180 / Math.PI - f.travel);      // > 0: on the right of the train
    return rel >= 0 ? f : Object.assign({}, f, THANE_EAST);
  }
  const exitBearing = f => N360(f.travel + (f.side === "right" ? 90 : -90));

  // when to show it: riding (not waiting) to Nerul from Thane or to Thane from Nerul, 5 min or less to go, or arrived
  function exitInfo(L, now, home) {
    if (!L || L.waiting || !L.trip) return null;
    const f = factsFor(L.trip.to, home);
    if (!f || L.trip.from !== f.from) return null;
    if (!L.arrived && !(L.eta - now <= 5)) return null;
    return Object.assign({ st: L.trip.to, bearing: exitBearing(f), label: `${f.exit} exit · ${f.side} side, facing forwards` }, f);
  }

  // low-pass on the circle: shortest way round, time-based, with a small dead band so a still phone stays still
  function makeFilter(tau = 0.3, dead = 1) {
    let v = null, t0 = 0;
    return {
      feed(deg, t) {
        if (v === null || t - t0 > 2000) v = N360(deg);
        else {
          const d = W180(deg - v), a = 1 - Math.exp(-Math.max(0, t - t0) / 1000 / tau);
          if (Math.abs(d) > dead) v = N360(v + a * d);
        }
        t0 = t; return v;
      },
      get v() { return v; },
    };
  }

  // is the compass trustworthy right now? A train is steel with motors.
  //  - its own accuracy estimate is poor
  //  - the field strength is far from the Earth's field here (steel, motors)
  //  - it turns while the gyroscope says the phone did not (or the other way round): fast check over ~3 s, and the
  //    compass-minus-gyro offset wandering from its slow average
  //  - no reading at all, or only just started
  // Any of these: unsure, and it stays unsure until the readings are clean for `clear` ms.
  function makeTrouble(o = {}) {
    const ACC = o.acc ?? 40, DRIFT = o.drift ?? 20, SLOW = o.slow ?? 25, FIELD = o.field ?? 0.3, CLEAR = o.clear ?? 4000, WARM = o.warm ?? 1200, TAU = o.tau ?? 20000;
    let hist = [], ema = null, emaT = 0, badUntil = -Infinity, first = null, why = "";
    return {
      feed(s) {
        const t = s.t;
        if (first === null) first = t;
        let bad = "";
        if (!(s.acc <= ACC)) bad = "accuracy";
        else if (s.field != null && Math.abs(s.field - 1) > FIELD) bad = "field";
        if (s.gyro != null) {
          hist.push({ t, deg: s.deg, gyro: s.gyro }); while (hist.length && t - hist[0].t > 4000) hist.shift();
          const old = hist.find(h => t - h.t >= 2500);
          if (old && !bad && Math.abs(W180(W180(s.deg - old.deg) - W180(s.gyro - old.gyro))) > DRIFT) bad = "drift";
          const off = W180(s.deg - s.gyro);
          if (ema === null) ema = off;
          else {
            if (!bad && Math.abs(W180(off - ema)) > SLOW) bad = "drift";
            ema = N360(ema + W180(off - ema) * Math.min(1, Math.max(0, t - emaT) / TAU));
          }
          emaT = t;
        }
        if (bad) { badUntil = t + CLEAR; why = bad; }
        const warm = t - first < WARM;
        return { unsure: warm || t < badUntil, reason: t < badUntil ? why : warm ? "warm" : "" };
      },
    };
  }

  // facing the exit within `enter` deg for `dwell` ms (sweeping past doesn't count): green and one tap;
  // it only rearms after turning away past `exit` deg, and never taps twice within `gap` ms
  function makeAlign(enter = 20, exit = 32, gap = 3000, dwell = 350) {
    let on = false, last = -Infinity, since = null;
    return {
      feed(err, t) {
        const a = Math.abs(W180(err)); let buzz = false;
        if (!on) {
          if (a > enter) since = null;
          else if (since === null) since = t;
          if (since !== null && t - since >= dwell) { on = true; if (t - last >= gap) { buzz = true; last = t; } }
        } else if (a > exit) { on = false; since = null; }
        return { on, buzz };
      },
      reset() { on = false; since = null; },
    };
  }

  // one sample in -> what to draw. rel: where the exit is relative to the phone's top/back, degrees clockwise.
  function makeGuide(bearing, o = {}) {
    const filt = makeFilter(o.tau, o.dead), trouble = makeTrouble(o), align = makeAlign(o.enter, o.exit, o.gap, o.dwell);
    return {
      feed(s) {
        const tr = trouble.feed(s), h = filt.feed(s.deg, s.t), rel = W180(bearing - h);
        if (tr.unsure) { align.reset(); return { mode: "unsure", reason: tr.reason, rel, ok: false, buzz: false }; }
        const a = align.feed(rel, s.t);
        return { mode: "live", reason: "", rel, ok: a.on, buzz: a.buzz };
      },
    };
  }

  const API = { W180, N360, FACTS, factsFor, exitBearing, exitInfo, makeFilter, makeTrouble, makeAlign, makeGuide };
  if (typeof module === "object" && module.exports) { module.exports = API; return; }

  // ---------------- browser ----------------
  const doc = root.document;
  const css = `
  /* ---------- exit guide (exit.js) ---------- */
  /* the exit side, as an orange glass badge of arrows on the card's corner; the kit's GlassBadge fills the slot, the plain look is the fallback */
  .xg { position: absolute; top: -17px; right: 22px; z-index: 3; pointer-events: none; }
  .xg-b { display: grid; place-items: center; min-width: 104px; height: 34px; } .xg-b > .lg-badge { display: inline-flex; }
  html:not(.lg) .xg-b, .xg-b:not(:has(.lg-badge)) { border-radius: 17px; background: #ea580c; color: #fff; font-size: 27px; font-weight: 700; line-height: 30px; letter-spacing: 2px; }
  html:not(.lg) body.xg-ok .xg-b { background: #059669; }
  .ticket:has(> .xg) { overflow: visible; }
  .xg-map { position: fixed; left: 50%; right: auto; top: auto; bottom: calc(max(14px, env(safe-area-inset-bottom)) + 12px); z-index: 9; transform: translate(-50%, 6px); opacity: 0; transition: opacity .2s, transform .2s; }
  body.map-on .xg-map.on { opacity: 1; transform: translate(-50%, 0); }
  @media (prefers-reduced-motion: reduce) {
    .xg-map { transition: none; }
  }`;
  const st = doc.createElement("style"); st.textContent = css; doc.head.appendChild(st);

  const S = { info: null, at: 0, on: false, askedAt: 0, lastSample: 0, guide: null, key: "", res: null, cls: "", rot: null, frame: 0, ft: 0, map: null };
  const hasCompass = () => !!(root.Native && typeof root.Native.heading === "function");
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // which way to point: from the compass where the exit is, seen from how the phone is held; without one, the side facing forwards
  const sideNow = i => S.res && S.res.mode === "live" && Math.abs(S.res.rel) > 8 ? (S.res.rel > 0 ? "right" : "left") : i.side;
  function inner(i) {
    const right = sideNow(i) === "right", ok = !!(S.res && S.res.mode === "live" && S.res.ok);
    return `<span class="xg-b" data-lg-badge="${right ? "›››" : "‹‹‹"}" data-flow="${right ? 1 : -1}" data-ok="${ok ? 1 : 0}" aria-hidden="true">${right ? "›››" : "‹‹‹"}</span>`;
  }
  const words = i => `${i.exit} exit · ${i.side} side, facing forwards. ${i.doors}`;
  function paint() {      // the arrows turn round as he turns
    if (!S.info) return;
    for (const b of doc.querySelectorAll(".xg-b")) {
      const right = sideNow(S.info) === "right", ok = !!(S.res && S.res.mode === "live" && S.res.ok), a = right ? "›››" : "‹‹‹", f = right ? "1" : "-1", o = ok ? "1" : "0";
      if (b.dataset.lgBadge === a && b.dataset.ok === o) continue;
      b.dataset.lgBadge = a; b.dataset.flow = f; b.dataset.ok = o; if (!b.querySelector(".lg-badge")) b.textContent = a;
      root.GLASS && root.GLASS.ok && root.GLASS.sync();
    }
  }
  // the hook in liveStation(): returns the card's top block (static HTML, so the minute re-render keeps the same nodes)
  root.exitSlot = function (L, now) {
    let i = null;
    try { i = exitInfo(L, now, doorXY(L.trip.to)); } catch { i = null; }
    S.info = i; S.at = Date.now();
    if (!i) return "";
    S.num = L.trip.t && L.trip.t.num;
    return `<div class="xg" role="img" aria-label="${esc(words(i))}" data-st="${esc(i.st)}">${inner(i)}</div>`;
  };

  function mapEl() {
    if (!S.map) { S.map = doc.createElement("div"); S.map.className = "xg xg-map"; S.map.setAttribute("role", "img"); doc.body.appendChild(S.map); }
    return S.map;
  }
  const cardOn = () => { const c = doc.querySelector("#stage .xg"); return !!(c && S.info && c.dataset.st === S.info.st); };
  function syncMap(show) {
    const m = mapEl();
    if (show) {
      if (m.dataset.st !== S.info.st) { m.dataset.st = S.info.st; m.innerHTML = inner(S.info); m.setAttribute("aria-label", words(S.info)); root.GLASS && root.GLASS.ok && root.GLASS.sync(); }
    }
    m.classList.toggle("on", show);
  }
  function setCls(c) {
    if (c === S.cls) return;
    const b = doc.body.classList; ["xg-live", "xg-ok", "xg-uns", "xg-warm"].forEach(k => b.remove(k));
    c.split(" ").filter(Boolean).forEach(k => b.add(k)); S.cls = c;
  }
  function classesFor(r) {
    if (!r) return S.on ? "xg-warm" : "";
    if (r.mode === "unsure") return r.reason === "warm" ? "xg-warm" : "xg-uns";
    return r.ok ? "xg-live xg-ok" : "xg-live";
  }

  root.onHeading = function (s) {
    if (!S.on || !S.guide || !s || typeof s.deg !== "number") return;
    S.lastSample = Date.now();
    const r = S.guide.feed(Object.assign({}, s, { t: s.t || Date.now() }));
    S.res = r;
    if (r.buzz) { try { root.FEEL && root.FEEL.select(); } catch {} }
    setCls(classesFor(r)); paint();
    if (!S.frame) S.frame = root.requestAnimationFrame(draw);
  };
  // the brackets glide to the filtered direction, shortest way round
  function draw(ts) {
    S.frame = 0;
    if (!S.on || !S.res) return;
    const want = S.res.rel, dt = S.ft ? Math.min(0.1, (ts - S.ft) / 1000) : 1; S.ft = ts;
    S.rot = S.rot === null ? want : S.rot + W180(want - S.rot) * Math.min(1, dt / 0.12);
    doc.documentElement.style.setProperty("--xg-rot", (S.rot - 90).toFixed(1) + "deg");
    if (Math.abs(W180(want - S.rot)) > 0.3) S.frame = root.requestAnimationFrame(draw); else S.ft = 0;
  }

  function tick() {
    const fresh = S.info && Date.now() - S.at < 3 * 60000, card = fresh && cardOn();
    const mapShow = !!(card && doc.body.classList.contains("map-on"));
    syncMap(mapShow);
    const want = !doc.hidden && (card || mapShow) && hasCompass();
    const key = want ? S.info.st : "";
    if (key !== S.key) { S.key = key; S.guide = want ? makeGuide(S.info.bearing) : null; S.res = null; S.rot = null; }
    if (want !== S.on) {
      S.on = want; S.askedAt = Date.now(); S.lastSample = 0;
      try { root.Native.heading(want); } catch {}
    }
    if (S.on && !S.lastSample && Date.now() - S.askedAt > 2500) { S.res = { mode: "unsure", reason: "none", rel: 0, ok: false }; }
    if (S.on && S.lastSample && Date.now() - S.lastSample > 2500) S.res = { mode: "unsure", reason: "stale", rel: 0, ok: false };
    setCls(S.on ? classesFor(S.res) : ""); if (fresh) paint();
  }
  root.EXIT = Object.assign({ state: S, tick }, API);
  setInterval(tick, 400);
  doc.addEventListener("visibilitychange", tick);
})(typeof window !== "undefined" ? window : globalThis);
