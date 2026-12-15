// The phone, pretended: a clock that starts where the situation does, GPS, motion, and the calls the app makes into Android.
(() => {
  const q = new URLSearchParams(location.search), start = new Date(`2026-12-16T${q.get("t") || "08:20"}:00+05:30`).getTime(), real = Date, t0 = real.now();
  const now = () => start + (real.now() - t0) * (+q.get("x") || 1);
  class D extends real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } } window.Date = D;
  for (const k of ["trip", "legNow", "gpsTrail", "stageNow", "ride", "pickedAt", "pickedRiding", "rang"]) localStorage.removeItem(k);
  localStorage.setItem("onboarded", "1");
  // the demo's own made-up places. "first": a new phone. "from"/"to" + pair: a friend somewhere else
  for (const k of ["home", "office", "pair", "setupDone", "setupPair", "pairAuto", "tempTrip", "cab"]) localStorage.removeItem(k);
  if (q.get("s") === "first") localStorage.removeItem("onboarded");
  else { const P = q.get("s") === "friend" ? [[19.021, 72.843, "Dadar"], [19.128, 72.873, "SEEPZ"], ["Dadar Metro", "SEEPZ"]] : [[19.2095, 72.9620, "Home"], [19.0205, 73.0170, "Office"], ["Thane", "Nerul"]];
    ["home", "office"].forEach((k, i) => localStorage.setItem(k, JSON.stringify({ lat: P[i][0], lng: P[i][1], name: P[i][2] }))); localStorage.setItem("pair", JSON.stringify(P[2])); localStorage.setItem("setupDone", "1"); if (q.get("cab")) localStorage.setItem("cab", '{"on":true}'); } if (q.get("pick")) localStorage.setItem("pickedAt", String(now()));
  const say = (k, d) => parent.postMessage({ k, d }, "*");
  window.Native = { gps() {}, info: () => JSON.stringify({ apk: "1.17", web: 47 }), openUri: u => (say("open", u.split("?")[0]), true), fps() {}, haptic: k => say("buzz", k), sfx() {}, hapticLevel: () => "rich", hapticStrong() {},
    gpsRate() {}, log() {}, drain: () => "[]", trip: () => true, tripActive: () => false, tripEnds() {}, wake: j => say("wake", j ? JSON.parse(j).to : ""), wakeStop() {}, wakeState: () => "{}", heading() {}, fixLocation: () => { say("open", "Android location settings"); setTimeout(() => onGps({ off: false }), 900); }, trainInfo() {} };
  addEventListener("load", () => {
    const S = q.get("s"), fix = (ll, speed = 0, acc = 12) => onGps({ lat: ll[0], lng: ll[1], acc, speed, t: Date.now() }), HOMEP = () => [19.2095, 72.9620], min = () => nowMin();
    const ride = dep => { const r = TT.TN.find(x => x[1] === dep), t = { id: "d", num: r[0], dep, arr: r[2], pf: r[3], origin: r[4], dest: r[5], stops: r[8] }, G = geom("Thane", "Nerul", timeline({ t, from: "Thane", to: "Nerul", base: midnight() })); return m => G.pointAt(kmSched(G.seg, m)); };
    let k = 0; const road = RD && HOMEP() && RD.route(HOMEP(), COORD("Thane"));
    const step = { first: () => fix([19.2095, 72.9620]), friend: () => fix([19.021, 72.843]), home: () => fix(HOMEP()), office: () => fix([19.0205, 73.0170]),
      auto: () => { const km = Math.min(road.km - .4, 1.6 + k * .012), i = Math.max(1, road.ck.findIndex(c => c > km)), u = (km - road.ck[i - 1]) / ((road.ck[i] - road.ck[i - 1]) || 1), a = road.pts[i - 1], b = road.pts[i]; fix([a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])], 7.5); },
      platform: () => fix([19.18606, 72.97695]), train: () => { const p = ride(+q.get("dep")); fix(p(min()), 12.5); window.onHeading && S === "train" && onHeading({ deg: 150 + Math.sin(k / 4) * 25, acc: 5, t: Date.now(), gyro: 150 + Math.sin(k / 4) * 25, field: 1, src: "rv" }); }, off: () => {} }[S] || (() => {});
    if (S === "train") { const p = ride(+q.get("dep")), RealD = window.Date; fix([19.18606, 72.97695]); for (const back of [9, 6, 4, 2, 1]) { const at = now() - back * 60000; if (at > midnight() + +q.get("dep") * 60000) { window.Date = class extends real { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }; try { onGps({ lat: p(min())[0], lng: p(min())[1], acc: 12, speed: 12.5, t: at }); live(); } finally { window.Date = RealD; } } } }
    step(); if (S === "off") onGps({ off: true }); setInterval(() => { k++; step(); }, 1000);
    if (q.get("late")) { const f = () => { const t = bestTrain(route().s || "Thane"); if (t) onTrainInfo(t.num, JSON.stringify({ t: Date.now(), position: { msg: "Between THANE - DIGHA GAON", d: +q.get("late"), a: true } })); }; setTimeout(f, 500); setInterval(f, 20000); }
    if (q.get("open")) setTimeout(() => openSheet(q.get("open")), 700);
  });
})();
