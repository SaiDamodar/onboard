// Structured JSON-line trip log, for debugging a real commute later. Never throws.
//   const G = makeTripLog({ write(line) | null, get(key), set(key, value), now() });
// With write (native file append, newline added by the native side) every line goes there. Without it, a ring of text
// (at most 250 KB, whole lines) lives in storage under "triplog", written at most every 5 s plus G.flush().
(function (root) {
  "use strict";
  const KEY = "triplog", CAP = 250 * 1024, FLUSH_MS = 5000, FIX_MS = 15000, FIX_FAST_MS = 5000;
  const DEC = { lat: 5, lng: 5, lon: 5 };
  const pad = n => (n < 10 ? "0" : "") + n;
  const stamp = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

  function clean(v, k, depth) {                 // rounds numbers, trims strings, caps depth, no cycles
    if (typeof v === "number") return isFinite(v) ? (Number.isInteger(v) ? v : +v.toFixed(DEC[k] || 2)) : null;
    if (typeof v === "string") return v.length > 300 ? v.slice(0, 300) + "..." : v;
    if (v == null || typeof v === "boolean") return v == null ? null : v;
    if (v instanceof Error) return clean(v.message, k, depth);
    if (depth >= 3 || typeof v !== "object") return null;
    if (Array.isArray(v)) return v.slice(0, 20).map(x => clean(x, k, depth + 1));
    const r = {};
    for (const key of Object.keys(v).slice(0, 30)) r[key] = clean(v[key], key, depth + 1);
    return r;
  }

  root.makeTripLog = function makeTripLog(o) {
    o = o || {};
    const write = typeof o.write === "function" ? o.write : null;
    const clock = typeof o.now === "function" ? o.now : Date.now;
    let buf = null, dirty = false, lastFlush = -Infinity, timer = null, lastKey = null, lastFix = -Infinity;

    const load = () => {
      if (buf === null) { buf = ""; try { const v = o.get && o.get(KEY); if (v && typeof v.text === "string") buf = v.text; } catch (e) { } trim(); }
      return buf;
    };
    function trim() {                            // drop oldest whole lines
      if (buf.length <= CAP) return;
      const cut = buf.indexOf("\n", buf.length - CAP);
      buf = cut < 0 ? "" : buf.slice(cut + 1);
    }
    function flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!dirty || buf === null) return;
      lastFlush = clock();
      try { o.set(KEY, { v: 1, text: buf }); dirty = false; return; } catch (e) { }
      try {                                      // storage full: keep the newest half
        const cut = buf.indexOf("\n", buf.length >> 1);
        o.set(KEY, { v: 1, text: cut < 0 ? "" : buf.slice(cut + 1) }); dirty = false;
      } catch (e) { /* stay in memory, retry next time */ }
    }
    function later(t) {
      if (t - lastFlush >= FLUSH_MS) return flush();
      if (!timer && typeof setTimeout === "function") {
        timer = setTimeout(() => { timer = null; flush(); }, Math.max(0, FLUSH_MS - (t - lastFlush)));
        if (timer && timer.unref) timer.unref();
      }
    }

    function log(ev, data) {
      try {
        const t = clock();
        data = data && typeof data === "object" ? data : {};
        if (ev === "fix" && t - lastFix < (data.fast ? FIX_FAST_MS : FIX_MS)) return null;
        const body = clean(data, "", 0) || {};
        for (const k of ["fast", "t", "at", "ev"]) delete body[k];
        const key = ev + "|" + JSON.stringify(body);
        if (key === lastKey) return null;        // identical repeat
        lastKey = key;
        if (ev === "fix") lastFix = t;
        const line = JSON.stringify(Object.assign({ t, at: stamp(t), ev: String(ev) }, body));
        if (write) { try { write(line); return line; } catch (e) { /* fall back to the ring */ } }
        load(); buf += line + "\n"; trim(); dirty = true; later(t);
        return line;
      } catch (e) { return null; }
    }
    return { log, flush: () => { try { flush(); } catch (e) { } }, text: () => { try { return load(); } catch (e) { return ""; } } };
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.makeTripLog;
})(typeof window !== "undefined" ? window : globalThis);
