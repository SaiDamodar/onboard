// Tactile + audible feedback. window.FEEL: tick detent tap select rapido warn arrive, slide(p), slideEnd(committed), on(), set().
// Native.haptic / Native.sfx when the app has them, navigator.vibrate otherwise, silent otherwise. Never throws.
(function () {
  'use strict';
  var NOTCH = 0.1, COMMIT = 0.8, HYST = 0.008, BACK = 0.785, MIN_GAP = 22;
  var PRESSABLE = 'button, .press, [data-trip], [data-sheet], [data-road], .switch, a';
  var VIB = { tick1: [9], tick: [13], tick3: [18], detent: [34], tap: [17], up: [8], select: [12, 14, 48], rapido: [24, 60, 55], warn: [45, 75, 45], arrive: [14, 40, 30] };

  function clock() { try { return window.performance.now(); } catch (e) { return Date.now(); } }
  function store(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function save(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }

  var hapticsOn = store('feel') !== 'off';
  var soundOn = store('sfxon') === 'on';      // silent unless he switches it on
  var strongOn = store('feelp') !== 'normal';      // strong unless he turns it down
  function push() { try { var n = nat('hapticStrong'); if (n) n.hapticStrong(strongOn); } catch (e) {} }

  function nat(name) {
    try { var n = window.Native; return n && typeof n[name] === 'function' ? n : null; } catch (e) { return null; }
  }
  function play(kind) {
    try {
      if (hapticsOn) {
        var n = nat('haptic');
        if (n) n.haptic(kind);
        else if (window.navigator && typeof window.navigator.vibrate === 'function' && VIB[kind]) window.navigator.vibrate(VIB[kind]);
      }
    } catch (e) {}
    try {
      if (soundOn) { var s = nat('sfx'); if (s) s.sfx(kind); }
    } catch (e) {}
  }

  // after the frame the finger asked for is under way: a call into Android in the middle of a drag makes the knob stutter
  function buzz(kind) { if (hapticsOn) setTimeout(function () { try { var n = nat('haptic'); if (n) n.haptic(kind); else if (window.navigator && typeof window.navigator.vibrate === 'function' && VIB[kind]) window.navigator.vibrate(VIB[kind]); } catch (e) {} }, 0); }
  // ---- direction slider ratchet ----  (vibration only, never a sound)
  var m = 0, out = false, lastAt = -1e9;
  function strength(n) { return n <= 3 ? 'tick1' : n <= 6 ? 'tick' : 'tick3'; }
  function gate(force) {
    var t = clock();
    if (!force && t - lastAt < MIN_GAP) return false;
    lastAt = t;
    return true;
  }
  function slide(p) {
    try {
      p = +p; if (!(p === p)) return;
      var a = Math.min(1, Math.abs(p));
      if (!out && a >= COMMIT) {                 // commit point, outwards: one detent (replaces the notch tick)
        out = true; if (m < 8) m = 8;
        while (a >= (m + 1) * NOTCH + HYST && m < 10) m++;
        if (gate(true)) buzz('detent');
        return;
      }
      if (out && a < BACK) {                     // back inside: one lighter tick, notch state re-synced
        out = false; m = Math.max(0, Math.min(7, Math.floor(a / NOTCH)));
        if (gate(false)) buzz('tick1');
        return;
      }
      var old = m;
      while (m < 10 && a >= (m + 1) * NOTCH + HYST) m++;
      while (m > 0 && a < m * NOTCH - HYST) m--;
      if (out && m < 8) m = 8;
      if (m !== old && gate(false)) buzz(strength(Math.max(m, old)));
    } catch (e) {}
  }
  function slideEnd(committed) {
    try {
      m = 0; out = false;
      lastAt = -1e9;
      buzz(committed ? 'select' : 'tick1');
    } catch (e) {}
  }

  // ---- press wiring ----
  function disabled(el) {
    try { return !!(el.disabled || (el.closest && el.closest('[disabled],[aria-disabled="true"]'))); } catch (e) { return false; }
  }
  function scrollable(el) {   // would a drag starting here probably become a scroll?
    try {
      for (var n = el; n && n.nodeType !== 9; n = n.parentNode) {
        if (n.scrollHeight > n.clientHeight + 1) {
          if (n === document.documentElement || n === document.body) return true;
          var o = window.getComputedStyle(n).overflowY;
          if (o === 'auto' || o === 'scroll') return true;
        }
      }
    } catch (e) {}
    return false;
  }
  var downs = {};   // pointerId -> { el, x, y, timer, fired }
  function fire(d) { if (!d.fired) { d.fired = true; if (d.timer) { clearTimeout(d.timer); d.timer = 0; } play('tap'); } }
  function release(id) {
    var d = downs[id]; if (!d) return null;
    delete downs[id];
    if (d.timer) { clearTimeout(d.timer); d.timer = 0; }
    try { d.el.classList.remove('pressing'); } catch (e) {}
    return d;
  }
  function wire() {
    var doc = window.document; if (!doc || !doc.addEventListener) return;
    doc.addEventListener('pointerdown', function (e) {
      try {
        if (e.isPrimary === false || (e.pointerType === 'mouse' && e.button) ) return;
        var t = e.target; if (!t || !t.closest) return;
        if (t.closest('#knob')) return;
        var el = t.closest(PRESSABLE); if (!el || disabled(el)) return;
        el.classList.add('pressing');
        var id = e.pointerId == null ? 0 : e.pointerId;
        release(id);
        var d = downs[id] = { el: el, x: e.clientX, y: e.clientY, timer: 0, fired: false, gone: false, t0: clock() };
        if (el.closest('.rpill')) { d.fired = true; return; }   // Rapido plays on click
        // Instant on touch-down, unless the page could start scrolling from here: then wait up to 45 ms
        // (pointermove past the touch slop or pointercancel cancels it; a quick lift fires it at once).
        if (!scrollable(el)) fire(d);
        else d.timer = setTimeout(function () { fire(d); }, 45);
      } catch (x) {}
    }, true);
    doc.addEventListener('pointermove', function (e) {
      try {
        var d = downs[e.pointerId == null ? 0 : e.pointerId];
        if (d && !d.fired && d.timer && (Math.abs(e.clientX - d.x) > 6 || Math.abs(e.clientY - d.y) > 6)) { clearTimeout(d.timer); d.timer = 0; d.fired = d.gone = true; }
      } catch (x) {}
    }, true);
    doc.addEventListener('pointerup', function (e) {
      try {
        var d = downs[e.pointerId == null ? 0 : e.pointerId];
        if (d && !d.fired && d.timer) fire(d);
        if (d && d.fired && !d.gone && !d.el.closest('.rpill')) setTimeout(function () { play('up'); }, Math.max(0, 55 - (clock() - d.t0)));      // the key comes back up
        release(e.pointerId == null ? 0 : e.pointerId);
      } catch (x) {}
    }, true);
    doc.addEventListener('pointercancel', function (e) {
      try {
        var id = e.pointerId == null ? 0 : e.pointerId, d = downs[id];
        if (d) d.fired = d.gone = true;   // scroll took over: no buzz
        release(id);
      } catch (x) {}
    }, true);
    doc.addEventListener('click', function (e) {
      try {
        var t = e.target; if (!t || !t.closest) return;
        var el = t.closest('.rpill'); if (el && !disabled(el)) play('rapido');
      } catch (x) {}
    }, true);
  }

  var F = {
    tick: function () { play('tick'); },
    detent: function () { play('detent'); },
    up: function () { play('up'); },
    tap: function () { play('tap'); },
    select: function () { play('select'); },
    rapido: function () { play('rapido'); },
    warn: function () { play('warn'); },
    arrive: function () { play('arrive'); },
    slide: slide,
    slideEnd: slideEnd,
    on: function (what) { return what === 'sound' ? soundOn : what === 'strong' ? strongOn : hapticsOn; },
    set: function (name, v) {
      try {
        if (name === 'haptics') { hapticsOn = !!v; save('feel', v ? 'on' : 'off'); }
        else if (name === 'strong') { strongOn = !!v; save('feelp', v ? 'strong' : 'normal'); push(); }
        else if (name === 'sound') { soundOn = !!v; save('sfxon', v ? 'on' : 'off'); }
      } catch (e) {}
    }
  };
  try { window.FEEL = F; wire(); push(); } catch (e) {}
})();
