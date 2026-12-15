"use strict";
// How late a train is right now, from a feed whose link is typed in Settings (Live trains). The app ships without a link, and asks
// nobody until there is one. Asked: GET <link><train number>, nothing about you. Answer: {t: ms, position: {d: minutes late, msg, a: sure}}.
// No link or no answer: the timetable.
let FEED_LAST = 0;
const FEED = {};                                            // train number -> {asked, t, late, msg, sure}
const liveUrl = () => localStorage.getItem("liveUrl") || (window.CFG || {}).live || "";
const feedOn = () => !!(liveUrl() && window.Native && typeof Native.trainInfo === "function");
window.onTrainInfo = (num, body) => {
  const f = FEED[num] ||= {}; let j; try { j = JSON.parse(body); } catch { return; }
  const p = j && j.position; if (!p || !Number.isFinite(+p.d) || +p.d < 0 || +p.d > 90) return;
  const t = Math.min(Date.now(), Number.isFinite(j.t) ? j.t : Date.now()); if (Date.now() - t > 5 * 60000) return;
  const was = f.late; Object.assign(f, { t, late: Math.round(+p.d), msg: String(p.msg || "").slice(0, 60), sure: p.a !== false });
  if (was !== f.late) LOG("feed", { train: num, late: f.late, where: f.msg, sure: f.sure });
  tickLive();
};
const feedOf = num => { const f = FEED[num]; return f && f.t && Date.now() - f.t < 4 * 60000 ? f : null; };
function askFeed(num, dep) {                                // at most every 30 s per train, only around the time it runs
  if (!feedOn() || document.hidden || !/^\d{4,6}$/.test(String(num)) || dep - nowMin() > 45) return;
  if (Date.now() - FEED_LAST < 4000) return;                // one question at a time, whatever is on screen
  const f = FEED[num] ||= {}; if (f.asked && Date.now() - f.asked < 30000) return; f.asked = FEED_LAST = Date.now();
  try { Native.trainInfo(String(num), liveUrl() + encodeURIComponent(num)); } catch { }
}
