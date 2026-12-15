// stage.js - which stage of the commute is the phone in?  Pure and standalone: no DOM, no clock, no storage.
//   home / office / walk / road / station / platform / train / unknown
// window.makeStage(saved) -> S;  S.push(obs) -> {stage, at, since, changed, prev, why};  S.now(t?);  S.save().
// Everything is decided from the observations handed in, so it replays deterministically in node.
// Principle: a stage changes only after 2+ agreeing observations over ~10-20 s (4 s if overwhelming),
// and each stage has its own "stay" rule, so a noisy fix, a red light or a roofed platform cannot flip it.
(function (root) {
  'use strict';
  var MIN = 60000, STALE = 45 * MIN;
  var STAGES = ['home', 'office', 'walk', 'road', 'station', 'platform', 'train', 'unknown'];
  var STN = { Thane: 1, Nerul: 1 };
  // thresholds (m/s, km, ms) in one place
  var T = {
    goodAcc: 150,          // a fix worse than this is ignored (keeps the stage)
    road: 2.5, walkLo: 0.5, walkHi: 2.2, walkMax: 3.0,   // road: mean over 15 s above 2.5; walk: mean 0.5-2.2, no sample over 3
    moveHome: 1.2,         // leaving a door (home/office) counts from this mean speed
    leaveZone: 4,          // inside a station, this speed means a vehicle is taking you away
    trainLeave: 4,         // leaving a platform along the track
    trainFast: 14,         // this fast on the track is a train, whatever happened before
    progPf: 0.08, progVib: 0.15, progFast: 0.25, progLong: 0.6, longMean: 8,   // km along the track
    homeR: 0.3, stnR: 0.25, pfR: 0.15, hold: 1.25,      // zone radii (km); a stage you are already in is held to radius x1.25
    roadDwell: 90000,      // arriving by road at a zone while still not walking: needs this long standing there
    walk45: 45000,         // road -> walk needs this long of steady walking pace (auto crawling in traffic is not a walk)
    offRelease: 60000, rideVoid: 2 * MIN                // off the track this long -> leave 'train'; trip engine overruled after 2 min
  };
  var num = function (v) { return typeof v === 'number' && isFinite(v) ? v : null; };
  var pair = function (o) { var p = { Thane: null, Nerul: null }; if (o && typeof o === 'object') { p.Thane = num(o.Thane); p.Nerul = num(o.Nerul); } return p; };

  function clean(o) {                       // untrusted input -> plain numbers, or null if there is no usable time
    if (!o || typeof o !== 'object') return null;
    var t = num(o.t); if (t === null) return null;
    var r = { t: t, gps: null, vib: null, trip: null }, g = o.gps, v = o.vib, p = o.trip;
    if (g && typeof g === 'object') {
      var acc = num(g.acc), sp = num(g.speed);
      if (acc !== null && acc >= 0) r.gps = { acc: acc, speed: sp !== null && sp >= 0 ? sp : -1, dHome: num(g.dHome), dOffice: num(g.dOffice),
        dStn: pair(g.dStn), dPf: pair(g.dPf), trackOff: num(g.trackOff), trackKm: num(g.trackKm), trackLen: num(g.trackLen) };
    }
    if (v && typeof v === 'object') r.vib = { moving: v.moving === true ? true : v.moving === false ? false : null };
    if (p && typeof p === 'object' && (p.state === 'wait' || p.state === 'ride' || p.state === 'done'))
      r.trip = { state: p.state, from: STN[p.from] ? p.from : null, to: STN[p.to] ? p.to : null };
    return r;
  }

  root.makeStage = function (saved, clock) {
    var stage = 'unknown', at = null, since = null, prev = null, why = 'no data yet';
    var lastT = null, lastInfoT = null, lastPfT = null, lastPfAt = null;
    var S = [], cand = null, run = null, offCount = 0, motionStart = null, lastGoodT = null, rideBadT = null, rideVoid = false, offTrackSince = null;

    try {                                    // restore: only a fresh, well-formed record
      var c0 = clock === undefined ? Date.now() : clock;
      if (saved && typeof saved === 'object' && saved.v === 1 && STAGES.indexOf(saved.stage) >= 0 && saved.stage !== 'unknown' &&
          num(saved.t) !== null && num(saved.since) !== null && num(saved.i) !== null && num(c0) !== null &&
          c0 - saved.t <= STALE && c0 - saved.t >= -5 * MIN && c0 - saved.i <= STALE) {
        stage = saved.stage; at = STN[saved.at] ? saved.at : null; since = saved.since; lastT = saved.t; lastInfoT = saved.i;
        prev = STAGES.indexOf(saved.prev) >= 0 ? saved.prev : null;
        if (num(saved.pf) !== null) { lastPfT = saved.pf; lastPfAt = STN[saved.pfAt] ? saved.pfAt : null; }
        why = 'restored';
      }
    } catch (e) { /* start fresh */ }

    function view(changed) { return { stage: stage, at: at, since: since, changed: !!changed, prev: prev, why: why }; }
    function commit(st, a, s, w) { prev = stage; stage = st; at = a; since = Math.max(s, since === null ? s : since); why = w; cand = null; offTrackSince = null; }

    function win(t, ms) {                    // speed stats over the last `ms`
      var n = 0, sum = 0, mx = 0, oldest = t;
      for (var i = S.length - 1; i >= 0; i--) {
        var s = S[i]; if (t - s.t > ms) break; if (s.v === null) continue;
        n++; sum += s.v; if (s.v > mx) mx = s.v; oldest = s.t;
      }
      return n ? { mean: sum / n, max: mx, span: t - oldest } : null;
    }

    function derive(t, g, onTrack) {         // speed from distance changes (speed == -1). Baseline 10-40 s; subtract the fix error so jitter is not speed
      var ref = null;
      for (var i = S.length - 1; i >= 0; i--) { var a = t - S[i].t; if (a < 10000) continue; if (a > 40000) break; ref = S[i]; }
      if (!ref) return null;
      var d = null;
      if (onTrack && ref.tk !== null) d = Math.abs(g.trackKm - ref.tk);
      else {
        var now = [g.dHome, g.dOffice, g.dStn.Thane, g.dStn.Nerul, g.dPf.Thane, g.dPf.Nerul];
        for (var k = 0; k < 6; k++) if (now[k] !== null && ref.d[k] !== null) d = Math.max(d === null ? 0 : d, Math.abs(now[k] - ref.d[k]));
      }
      if (d === null) return null;
      return Math.max(0, d * 1000 - Math.max(g.acc + ref.acc, 80)) / ((t - ref.t) / 1000);
    }

    function near(p, r) { var b = null; for (var k in p) if (p[k] !== null && p[k] <= r && (b === null || p[k] < p[b])) b = k; return b; }
    var mk = function (st, a, strong, w, hint, minDwell) { return { st: st, at: a, strong: !!strong, why: w, hint: hint, minDwell: minDwell || 0 }; };

    function classify(o, good) {
      var t = o.t, trip = o.trip, g = o.gps;
      // 1. the app's own trip engine outranks us, unless good GPS clearly says otherwise for 2 min
      if (!trip || trip.state !== 'ride') { rideVoid = false; rideBadT = null; }
      else if (good && g.acc <= 100 && g.trackOff !== null && g.trackOff * 1000 > Math.max(250, 3 * g.acc)) {
        if (rideBadT === null) rideBadT = t; else if (t - rideBadT > T.rideVoid) rideVoid = true;
      } else rideBadT = null;
      var tripTrain = trip && trip.state === 'ride' && !rideVoid;
      if (tripTrain) return mk('train', stage === 'train' ? at : (trip.from || (lastPfT !== null && t - lastPfT < 300000 ? lastPfAt : null)), true, 'trip engine says ride');
      if (!good) {
        if (stage === 'train' && trip && trip.state === 'done' && trip.to) return mk('platform', trip.to, false, 'trip engine says arrived at ' + trip.to);
        return null;                         // no usable fix: keep the stage (roofed platforms)
      }

      // 2. features from this fix
      var onTrack = g.trackOff !== null && g.trackKm !== null && g.trackOff * 1000 <= Math.max(35, 1.2 * g.acc);
      var sample = { t: t, acc: g.acc, tk: onTrack ? g.trackKm : null, v: null,
        d: [g.dHome, g.dOffice, g.dStn.Thane, g.dStn.Nerul, g.dPf.Thane, g.dPf.Nerul] };
      var v = g.speed >= 0 ? g.speed : derive(t, g, onTrack);
      if (v === null && o.vib && o.vib.moving === false) v = 0;
      sample.v = v;
      var prevT = S.length ? S[S.length - 1].t : null;
      S.push(sample); while (S.length > 1 && t - S[0].t > 70000) S.shift();
      var w15 = win(t, 15000), spd = w15 ? w15.mean : null;
      if (v !== null) {                      // when did the current movement begin (for `since`)
        if (v > T.moveHome && motionStart === null) motionStart = prevT !== null && t - prevT <= 15000 ? prevT : t;
        else if (v < 0.6) motionStart = null;
      }
      if (lastGoodT !== null && t - lastGoodT > 30000) run = null;     // can't know what happened in a gap
      lastGoodT = t;
      if (onTrack) { if (!run || (spd !== null && spd < 1)) run = { t0: t, km0: g.trackKm }; offCount = 0; }
      else if (++offCount >= 2) run = null;                            // one stray fix does not break the run
      var prog = run ? Math.abs(g.trackKm - run.km0) : 0, dir = run ? Math.sign(g.trackKm - run.km0) : 0;
      var rmean = run && t > run.t0 ? prog * 1000 / ((t - run.t0) / 1000) : 0;
      var desc = (spd === null ? 'speed ?' : 'speed ' + spd.toFixed(1) + ' m/s') + (onTrack ? ' on track' : g.trackOff !== null ? ' off track' : '');
      var vm = !!(o.vib && o.vib.moving === true);
      var fromPf = stage === 'platform' || (lastPfT !== null && t - lastPfT <= 300000);

      // 3. moving along the track = train. An auto on the road beside it must not count: need a platform behind us, or 0.6 km at train pace
      var te = null, need = Math.max(T.progPf, 2 * g.acc / 1000);
      if (onTrack && run && spd !== null) {
        if (fromPf && spd > T.trainLeave && prog >= need) te = 'leaving platform along track';
        else if (fromPf && vm && spd > T.road && prog >= Math.max(T.progVib, need)) te = 'vibration and progress along track';
        else if (prog >= T.progLong && rmean >= T.longMean) te = 'sustained progress on track';
        else if (spd >= T.trainFast && prog >= T.progFast) te = 'fast on track';
      }
      if (te) {
        var tAt = stage === 'train' ? at : (stage === 'platform' ? at : (lastPfT !== null && t - lastPfT <= 300000 && lastPfAt) ||
          (dir > 0 ? 'Thane' : dir < 0 ? 'Nerul' : (g.trackLen !== null && g.trackKm > g.trackLen / 2 ? 'Nerul' : 'Thane')));
        return mk('train', tAt, spd > 8, te + ', ' + desc, run.t0);
      }

      // 4. stages we hold on to while their zone still contains us
      var sl = Math.min(g.acc, 100) / 2000, slow = spd === null || spd < T.road;
      var pfK = near(g.dPf, T.pfR + sl), stK = near(g.dStn, T.stnR + sl);
      var keep = function (w) { return mk(stage, at, false, w + ', ' + desc); };
      if (stage === 'platform' && at && g.dPf[at] !== null && g.dPf[at] <= T.pfR * T.hold + sl) return keep('on ' + at + ' platform');
      if (stage === 'station' && at && g.dStn[at] !== null && g.dStn[at] <= T.stnR * T.hold + sl && !(spd > T.leaveZone)) {
        if (pfK && slow) return mk('platform', pfK, false, 'at ' + pfK + ' platform, ' + desc);
        return keep('at ' + at + ' station');
      }
      var dHome = g.dHome, dOff = g.dOffice;
      if (stage === 'home' && dHome !== null && dHome <= T.homeR * T.hold + sl && !(spd >= T.moveHome)) return keep('at home');
      if (stage === 'office' && dOff !== null && dOff <= T.homeR * T.hold + sl && !(spd >= T.moveHome)) return keep('at office');

      // 5. standing or strolling inside a zone
      var released = true;                   // a train stays a train until the GPS has been off the track for a while
      if (stage === 'train' && g.trackOff !== null) {
        if (g.trackOff * 1000 > Math.max(150, 3 * g.acc)) { if (offTrackSince === null) offTrackSince = t; } else offTrackSince = null;
        released = offTrackSince !== null && t - offTrackSince >= T.offRelease;
      }
      var walk45 = (function () { var w = win(t, T.walk45); return !!w && w.span >= 40000 && w.max <= 2.8 && w.mean >= 0.7 && w.mean <= T.walkHi; })();
      var rd = stage === 'road' && !walk45 ? T.roadDwell : 0;     // auto stopped in traffic near a door is still an auto
      if (slow) {
        if (pfK) return mk('platform', pfK, false, 'at ' + pfK + ' platform, ' + desc, undefined, rd);
        if (stK) return mk('station', stK, false, 'at ' + stK + ' station, ' + desc, undefined, rd);
        if (released) {
          var homeIn = function (d) { return d !== null && ((d <= T.homeR + sl && (spd === null || spd < T.moveHome)) || (d <= 0.1 && spd < T.road)); };
          if (homeIn(dHome)) return mk('home', null, false, 'at home, ' + desc, undefined, rd);
          if (homeIn(dOff)) return mk('office', null, false, 'at office, ' + desc, undefined, rd);
        }
      }
      if (!released) return null;

      // 6. moving on the ground
      if (onTrack && spd !== null && spd >= 9 && stage !== 'road') return null;   // too fast for an auto and on the line: wait for the train evidence, don't flash 'road'
      if (spd !== null && spd > T.road) return mk('road', null, spd > 5, desc, motionStart === null ? t : motionStart);
      var w20 = win(t, 20000);
      if (w20 && w20.mean >= T.walkLo && w20.mean <= T.walkHi && w20.max <= T.walkMax && !(stage === 'road' && !walk45))
        return mk('walk', null, false, desc, motionStart === null ? t : motionStart);
      if (stage === 'train' && g.trackOff !== null) return mk('unknown', null, false, 'off the track and standing still, no stage to claim');   // released above
      return null;
    }

    function step(obs) {
      var o = clean(obs);
      if (!o || (lastT !== null && o.t <= lastT)) return view(false);   // junk or out of order
      var t = o.t, changed = false, g = o.gps, good = !!g && g.acc <= T.goodAcc;
      lastT = t; if (since === null) since = t;
      if (stage !== 'unknown' && lastInfoT !== null && t - lastInfoT > STALE) { commit('unknown', null, lastInfoT + STALE, 'no information for 45 min'); changed = true; }
      var c = classify(o, good);
      if (good || (o.trip && o.trip.state === 'ride' && !rideVoid)) lastInfoT = t;
      if (c) {
        why = c.why;
        var key = c.st + '|' + (c.at || '');
        if (c.st === stage && (c.at || null) === at) cand = null;
        else {
          if (cand && cand.k === key) { cand.n++; cand.last = t; if (c.hint !== undefined) cand.since = Math.min(cand.since, c.hint); }
          else cand = { k: key, st: c.st, at: c.at || null, first: t, last: t, n: 1, since: Math.min(t, c.hint === undefined ? t : c.hint) };
          var dw = c.minDwell || (c.strong ? 4000 : c.st === 'train' ? 10000 : c.st === 'road' ? 12000 : c.st === 'walk' ? 20000 : 15000);
          if (cand.n >= 2 && t - cand.first >= dw) { commit(cand.st, cand.at, cand.since, c.why); changed = true; }
        }
      } else {
        if (cand && t - cand.last > 60000) cand = null;                 // evidence went cold
        if (!good) why = 'no usable gps, keeping ' + stage;
        else if (changed === false) why = 'no clear evidence, keeping ' + stage;
      }
      if (stage === 'platform') { lastPfT = t; lastPfAt = at; }
      return view(changed);
    }

    return {
      push: function (obs) { try { return step(obs); } catch (e) { return view(false); } },
      now: function (t) {                    // pass the current time to let a long silence turn into 'unknown'
        try {
          var tt = num(t);
          if (tt !== null && stage !== 'unknown' && lastInfoT !== null && tt - lastInfoT > STALE) commit('unknown', null, lastInfoT + STALE, 'no information for 45 min');
        } catch (e) { /* view only */ }
        var r = view(false); delete r.changed; return r;
      },
      save: function () { return { v: 1, t: lastT, stage: stage, at: at, since: since, prev: prev, i: lastInfoT, pf: lastPfT, pfAt: lastPfAt }; }
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
