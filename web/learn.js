// Learns how long each leg of the commute really takes. Pure: storage is injected, nothing touches the DOM.
//   const L = makeLearn({ get(key), set(key, value) });   // values are plain JSON objects
// Loads as a browser script (window.makeLearn) and in node (module.exports).
(function (root) {
  "use strict";
  const KEY = "learn";
  // sane [min, max] minutes per leg
  const LEGS = {
    "home>Thane": [5, 90], "Thane>platform": [1, 25], "office>Nerul": [3, 90],
    "Nerul>platform": [1, 25], "Nerul>office": [3, 90], "Thane>home": [5, 120],
  };
  // any other station: from the door to it, its entrance to the platform, and back to the door
  const limit = leg => LEGS[leg] || (typeof leg !== "string" || leg.length > 80 ? null : /^door>./.test(leg) ? [2, 90] : /.>platform$/.test(leg) ? [1, 25] : /.>door$/.test(leg) ? [2, 120] : null);
  const MAX_KMH = 45, WINDOW = 12, ENOUGH = 3, KEEP_TRIPS = 60, KEEP_SCORES = 40, MAX_JSON = 40000;
  const BANDS = ["am", "day", "pm"];
  const num = x => typeof x === "number" && isFinite(x);
  const r1 = x => Math.round(x * 10) / 10;
  const bandOf = t => { const h = new Date(t).getHours(); return h < 11 ? "am" : h < 17 ? "day" : "pm"; };
  const weekend = t => { const d = new Date(t).getDay(); return d === 0 || d === 6 ? 1 : 0; };
  const med = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  const OLD = { Thane: "home>Thane", Nerul: "office>Nerul" };

  // how far from the median still counts as normal: 3 robust sigmas, never under 3 min (MAD = 0 guard)
  const reach = (v, m) => Math.max(3 * 1.4826 * med(v.map(x => Math.abs(x - m))), 3);
  const robust = v => { const m = med(v), r = reach(v, m), k = v.filter(x => Math.abs(x - m) <= r); return med(k.length ? k : v); };
  // v is oldest -> newest. Last 4 all clearly off the older ones, the same way and agreeing with each other = a lasting change.
  function centre(v) {
    if (v.length >= 7) {
      const tail = v.slice(-4), old = v.slice(0, -4), mo = med(old), r = reach(old, mo);
      const off = tail.every(x => x > mo + r) || tail.every(x => x < mo - r);
      if (off && Math.max(...tail) - Math.min(...tail) <= Math.max(6, 0.3 * med(tail))) return med(tail);
    }
    return robust(v);
  }

  root.makeLearn = function makeLearn(io, opts) {
    io = io || {};
    const clock = (opts && opts.now) || Date.now;
    let S = null;

    const okTrip = e => e && num(e.m) && num(e.t) && (e.d === 0 || e.d === 1) && BANDS.includes(e.b);
    const okScore = e => e && num(e.p) && num(e.a) && num(e.t);
    function load() {
      if (S) return S;
      let raw = null;
      try { raw = io.get(KEY); if (typeof raw === "string") raw = JSON.parse(raw); } catch (e) { raw = null; }
      S = { v: 1, mig: 0, legs: {}, sc: {} };
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        S.mig = raw.mig ? 1 : 0;
        for (const leg of new Set([...Object.keys(LEGS), ...Object.keys(raw.legs || {}), ...Object.keys(raw.sc || {})])) {
          const lim = limit(leg); if (!lim) continue; const [lo, hi] = lim;
          const a = raw.legs && raw.legs[leg], b = raw.sc && raw.sc[leg];
          if (Array.isArray(a)) S.legs[leg] = a.filter(e => okTrip(e) && e.m >= lo && e.m <= hi).map(e => ({ m: e.m, t: e.t, d: e.d, b: e.b })).slice(-KEEP_TRIPS);
          if (Array.isArray(b)) S.sc[leg] = b.filter(okScore).map(e => ({ p: e.p, a: e.a, t: e.t })).slice(-KEEP_SCORES);
        }
      }
      return S;
    }
    function save() {
      try {
        for (let keep = KEEP_TRIPS, ks = KEEP_SCORES; ; keep = keep >> 1, ks = ks >> 1) {
          for (const leg in S.legs) S.legs[leg] = S.legs[leg].slice(-keep);
          for (const leg in S.sc) S.sc[leg] = S.sc[leg].slice(-ks);
          if (JSON.stringify(S).length <= MAX_JSON || keep <= 2) break;
        }
        io.set(KEY, S);
      } catch (e) { /* storage full or broken: keep going in memory */ }
    }
    const trips = leg => load().legs[leg] || [];

    function add(leg, minutes, o) {
      try {
        o = o || {};
        const lim = limit(leg);
        if (!lim) return { kept: false, why: "unknown leg" };
        if (!num(minutes)) return { kept: false, why: "not a number" };
        if (minutes < lim[0]) return { kept: false, why: "too short" };
        if (minutes > lim[1]) return { kept: false, why: "too long" };
        if (num(o.km) && o.km > 0 && o.km / (minutes / 60) > MAX_KMH) return { kept: false, why: "too fast" };
        const t = num(o.t) ? o.t : clock();
        const s = load();
        (s.legs[leg] = s.legs[leg] || []).push({ m: r1(minutes), t, d: weekend(t), b: bandOf(t) });
        save();
        return { kept: true, why: "ok" };
      } catch (e) { return { kept: false, why: "error" }; }
    }

    function usual(leg, o) {
      o = o || {};
      const t = num(o.t) ? o.t : clock(), fb = num(o.fallback) ? o.fallback : null;
      try {
        const all = trips(leg), inb = all.filter(e => e.b === bandOf(t));
        const wk = weekend(t);
        const split = inb.filter(e => e.d === 0).length >= ENOUGH && inb.filter(e => e.d === 1).length >= ENOUGH;
        let pool = (split ? inb.filter(e => e.d === wk) : inb).slice(-WINDOW), cap = 1;
        if (pool.length < 2 && all.length >= 4) { pool = all.slice(-WINDOW); cap = 0.5; }   // other times of day: half trust at most
        const n = pool.length;
        if (n < 2) return { min: fb, n, from: "default" };
        const c = centre(pool.map(e => e.m));
        const w = Math.min(n >= 5 ? 1 : (n - 1) / 4, cap);          // 2 -> .25, 3 -> .5, 4 -> .75, 5+ -> 1
        return { min: r1(fb == null ? c : fb + (c - fb) * w), n, from: w >= 1 ? "learned" : "mixed" };
      } catch (e) { return { min: fb, n: 0, from: "default" }; }
    }

    function score(leg, predicted, actual, t) {
      try {
        if (!limit(leg) || !num(predicted) || !num(actual)) return false;
        const s = load();
        (s.sc[leg] = s.sc[leg] || []).push({ p: r1(predicted), a: r1(actual), t: num(t) ? t : clock() });
        save();
        return true;
      } catch (e) { return false; }
    }
    function bias(leg) {
      try {
        const v = (load().sc[leg] || []).slice(-WINDOW).map(e => e.a - e.p);
        if (v.length < 4) return 0;
        return r1(Math.max(-6, Math.min(6, med(v))));
      } catch (e) { return 0; }
    }

    function summary() {
      const out = [];
      try {
        for (const leg of new Set([...Object.keys(LEGS), ...Object.keys(load().legs)])) for (const band of BANDS) {
          const v = trips(leg).filter(e => e.b === band).slice(-WINDOW).map(e => e.m);
          if (!v.length) continue;
          const s = v.slice().sort((x, y) => x - y), i = 0.8 * (s.length - 1), lo = Math.floor(i);
          const p80 = s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
          out.push({ leg, band, n: v.length, median: r1(centre(v)), p80: r1(p80), bias: bias(leg) });
        }
      } catch (e) { /* summary is for display only */ }
      return out;
    }

    // old index.html format: {"Thane|am": [minutes...]}. Imported once; the old values were never timestamped.
    function migrate(old) {
      const res = { imported: 0, skipped: 0 };
      try {
        const s = load();
        if (s.mig) return Object.assign(res, { already: true });
        s.mig = 1;
        if (typeof old === "string") old = JSON.parse(old);
        if (old && typeof old === "object" && !Array.isArray(old)) {
          const fresh = {};
          for (const k in old) {
            const [st, b] = k.split("|"), leg = OLD[st];
            if (!leg || !BANDS.includes(b) || !Array.isArray(old[k])) { res.skipped++; continue; }
            for (const m of old[k]) {
              if (num(m) && m >= LEGS[leg][0] && m <= LEGS[leg][1]) { (fresh[leg] = fresh[leg] || []).push({ m: r1(m), t: 0, d: 0, b }); res.imported++; }
              else res.skipped++;
            }
          }
          for (const leg in fresh) s.legs[leg] = fresh[leg].concat(s.legs[leg] || []);   // old data sits before anything newer
        }
        save();
      } catch (e) { /* corrupt: start clean */ }
      return res;
    }

    return { add, usual, score, bias, summary, migrate, legs: Object.keys(LEGS) };
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.makeLearn;
})(typeof window !== "undefined" ? window : globalThis);
