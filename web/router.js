// MMR phase 2: journey planner over window.NET (web/net.js). Works in the app and in node tests.
// RAPTOR (round-based): round k = journeys using k trains, so k-1 changes. Up to 3 trains (2 changes).
// Times are minutes after today's midnight; yesterday's and tomorrow's trains are included so
// late-night searches work.
(function (root) {
  "use strict";
  const DEFAULT_CHANGE = 4;   // minutes to change trains at a station not listed in NET.change
  const SEAT_EARLY = 10;      // train starts at your station: be there 10 min early to get a seat
  const THROUGH_EARLY = 5;    // train comes from elsewhere, or a metro: no seat to wait for, a 5 min platform buffer
  const seated = leg => !!leg.startsHere && !(leg.train && leg.train[2].includes("M"));
  const CHANGE_WORTH = 10;    // an extra change must save at least this many minutes to be suggested

  const RUNS = {
    daily: () => true, not_sunday: d => d !== 0, sunday_only: d => d === 0,
    weekdays_only: d => d >= 1 && d <= 5, not_saturday: d => d !== 6, saturday_only: d => d === 6,
    not_fri_sat: d => d !== 5 && d !== 6, not_thu_fri: d => d !== 4 && d !== 5,
  };

  function make(NET) {
    const N = NET.stations.length;
    const change = s => NET.change[s] ?? DEFAULT_CHANGE;
    const cache = {};
    // metro: one row per stop pattern + its start times (tools/metro.py) -> single trips like the rail ones
    const TRAINS = NET.trains.concat(...(NET.metro || []).map(m => m[7].map(st =>
      [m[0], m[1], m[2], m[3], m[4], m[5], m[6].map((v, i) => i % 3 === 1 ? (v + st) % 1440 : v)])));
    // walking links between a metro station and the rail station next to it: station -> [[station, minutes], ...]
    const foot = Array.from({ length: N }, () => []);
    (NET.walk || []).forEach(([a, b, w]) => foot[a].push([b, w]));

    // trips that run on calendar day `dow`, plus the day before/after, as absolute-time stop lists,
    // grouped into patterns (same station sequence) for RAPTOR
    function index(dow) {
      if (cache[dow]) return cache[dow];
      const pats = new Map();
      for (const off of [-1, 0, 1]) {
        const d = (dow + off + 7) % 7;
        for (const t of TRAINS) {
          if (!(RUNS[NET.runs[t[3]]] || RUNS.daily)(d)) continue;
          const f = t[6], st = [], tm = [], pf = [];
          let prev = -1, add = 0;
          for (let i = 0; i < f.length; i += 3) {
            let m = f[i + 1] + add; if (m < prev) { add += 1440; m += 1440; } prev = m;
            st.push(f[i]); tm.push(m + off * 1440); pf.push(NET.pfs[f[i + 2]]);
          }
          if (tm[tm.length - 1] < -60 || tm[0] > 2 * 1440) continue;
          const key = st.join(",");
          if (!pats.has(key)) pats.set(key, { stops: st, trips: [] });
          pats.get(key).trips.push({ t, tm, pf });
        }
      }
      const patterns = [...pats.values()];
      patterns.forEach(p => p.trips.sort((a, b) => a.tm[0] - b.tm[0]));
      const at = Array.from({ length: N }, () => []);   // station -> [[pattern, position], ...]
      patterns.forEach((p, pi) => p.stops.forEach((s, j) => at[s].push([pi, j])));
      return (cache[dow] = { patterns, at });
    }

    // earliest trip of pattern p leaving position j at or after time `ready`
    function catchTrip(p, j, ready) {
      let lo = 0, hi = p.trips.length;            // trips are sorted by first time; same pattern => no overtaking
      while (lo < hi) { const m = (lo + hi) >> 1; if (p.trips[m].tm[j] < ready) lo = m + 1; else hi = m; }
      return lo < p.trips.length ? p.trips[lo] : null;
    }

    // all Pareto-best journeys (fewer trains vs earlier arrival) from `from` leaving at/after `dep`
    function raptor(from, to, dep, dow, K = 3) {
      const { patterns, at } = index(dow);
      const best = new Float64Array(N).fill(Infinity);
      let prev = new Float64Array(N).fill(Infinity), pwalk = new Uint8Array(N);
      prev[from] = dep; best[from] = dep;
      const parents = [];
      let marked = new Set([from]);
      const out = [];
      for (let k = 1; k <= K && marked.size; k++) {
        const cur = Float64Array.from(prev), par = new Array(N), next = new Set(), cwalk = Uint8Array.from(pwalk);
        const Q = new Map();
        for (const s of marked) for (const [pi, j] of at[s]) if (!Q.has(pi) || Q.get(pi) > j) Q.set(pi, j);
        for (const [pi, j0] of Q) {
          const p = patterns[pi];
          let trip = null, board = -1;
          for (let j = j0; j < p.stops.length; j++) {
            const s = p.stops[j];
            if (trip) {
              const arr = trip.tm[j];
              if (arr < best[s] && arr < best[to]) { cur[s] = arr; best[s] = arr; par[s] = { trip, board, alight: j, p }; next.add(s); cwalk[s] = 0; }
            }
            if (prev[s] < Infinity) {
              const ready = prev[s] + (k > 1 && s !== from && !pwalk[s] ? change(s) : 0);   // a walk already includes the change
              if (!trip || ready <= trip.tm[j]) {
                const t2 = catchTrip(p, j, ready);
                if (t2 && (!trip || t2.tm[j] < trip.tm[j])) { trip = t2; board = j; }
              }
            }
          }
        }
        // walk from where trains got you to the station next door (rail <-> metro)
        for (const s of [...next]) for (const [s2, w] of foot[s]) {
          const t = cur[s] + w;
          if (t < best[s2] && t < best[to]) { cur[s2] = t; best[s2] = t; par[s2] = { walk: true, from: s, dep: cur[s], arr: t }; next.add(s2); cwalk[s2] = 1; }
        }
        parents.push(par);
        if (par[to]) out.push({ k, arr: cur[to], legs: legsOf(parents, to, k) });
        prev = cur; pwalk = cwalk; marked = next;
      }
      return out;
    }

    function legsOf(parents, to, k) {
      const legs = []; let s = to;
      for (let r = k - 1; r >= 0; r--) {
        let q = parents[r][s], rr = r;
        while (!q && rr > 0) q = parents[--rr][s];   // reached earlier round, unchanged since
        if (!q) break;
        if (q.walk) {                                // walked here from the train's last stop (same round)
          legs.unshift({ walk: true, from: q.from, to: s, dep: q.dep, arr: q.arr, mins: q.arr - q.dep, stops: [q.from, s], times: [q.dep, q.arr] });
          s = q.from; q = parents[rr][s];
          while (!q && rr > 0) q = parents[--rr][s];
          if (!q || q.walk) break;
        }
        const { trip, board, alight, p } = q;
        legs.unshift({ train: trip.t, from: p.stops[board], to: p.stops[alight], dep: trip.tm[board], arr: trip.tm[alight],
                       pf: trip.pf[board], stops: p.stops.slice(board, alight + 1), times: trip.tm.slice(board, alight + 1),
                       startsHere: board === 0 });
        s = p.stops[board]; r = rr;
      }
      return legs;
    }

    // what the app shows: best journey leaving at/after `dep` (fewer changes unless a change saves
    // CHANGE_WORTH min), plus when to be at the station
    function plan(from, to, dep, dow, opts = {}) {
      const opt = raptor(from, to, dep, dow, opts.maxTrains || 3);
      if (!opt.length) return null;
      // a change has to be worth it: each extra train must save CHANGE_WORTH minutes
      const cost = o => o.arr + (o.k - 1) * CHANGE_WORTH;
      const pick = opt.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      const first = pick.legs[0], trains = pick.legs.filter(l => !l.walk).length;
      const early = seated(first) ? SEAT_EARLY : THROUGH_EARLY;
      return Object.assign({}, pick, { dep: first.dep, changes: trains - 1, beAt: first.dep - early, seat: seated(first), options: opt });
    }

    // the next n journeys, each leaving after the previous one's first train
    function next(from, to, dep, dow, n = 5, opts) {
      const res = []; let t = dep;
      while (res.length < n) {
        const j = plan(from, to, t, dow, opts);
        if (!j || j.dep > dep + 1440) break;
        if (!res.length || j.dep !== res[res.length - 1].dep || j.arr !== res[res.length - 1].arr) res.push(j);
        t = j.dep + 1;
      }
      return res;
    }

    const find = name => NET.stations.findIndex(s => s[0].toLowerCase() === String(name).toLowerCase());
    return { raptor, plan, next, find, index, SEAT_EARLY, THROUGH_EARLY, seated };
  }

  root.makeRouter = make;
})(typeof window !== "undefined" ? window : globalThis);
