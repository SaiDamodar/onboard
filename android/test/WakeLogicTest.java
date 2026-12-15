package home.sai.nerul;
import java.util.HashSet;
import java.util.Set;
/** javac -d /tmp/x src/home/sai/nerul/WakeLogic.java test/WakeLogicTest.java && java -cp /tmp/x home.sai.nerul.WakeLogicTest */
public class WakeLogicTest {
    static int bad = 0;
    static void ok(String w, boolean c, Object got) { if (!c) bad++; System.out.println((c ? "ok   " : "BAD  ") + w + (c ? "" : ": " + got)); }

    // a 30 min ride on a straight track, Thane (19.186, 72.976) to Nerul (19.033, 73.019); one point a minute
    static final long T = 1797324000000L, MIN = 60_000L;
    static final double A0 = 19.186, B0 = 72.976, A1 = 19.033, B1 = 73.019;
    static double[][] line() { double[][] l = new double[31][]; for (int i = 0; i <= 30; i++) l[i] = pos(i, 30 - i); return l; }
    static double[] pos(double minsIn, double m) { double f = minsIn / 30; return new double[]{A0 + f * (A1 - A0), B0 + f * (B1 - B0), m}; }

    /** runs a ride: train `late` min behind the timetable; fixes every 5 s while gps(t) is true; returns minutes after T it rang, or NaN */
    interface Gps { boolean on(double min); }
    static double ride(WakeLogic w, double late, Gps gps, double acc, double from) {
        for (long t = T + Math.round(from * MIN); t <= T + 60 * MIN; t += 5000) {
            double min = (t - T) / (double) MIN, in = Math.max(0, Math.min(30, min - late));
            boolean r;
            if (gps.on(min)) { double[] p = pos(in, 0); r = w.fix(p[0], p[1], acc, t, t); } else r = w.step(t);
            if (r) return min;
        }
        return Double.NaN;
    }
    static WakeLogic nerul() { return new WakeLogic("99001@1", T, T + 30 * MIN, 3, line(), false); }
    static boolean near(double got, double want, double tol) { return !Double.isNaN(got) && Math.abs(got - want) <= tol; }

    public static void main(String[] a) {
        double r;
        r = ride(nerul(), 0, m -> true, 10, 0);  ok("on time: rings 3 min before Nerul (1 min after Juinagar)", near(r, 27, 0.1), r);
        r = ride(nerul(), 8, m -> true, 10, 0);  ok("8 min late, GPS: the fixes hold it back to 3 min before the late arrival", near(r, 35, 0.1), r);
        r = ride(nerul(), 0, m -> false, 10, 0); ok("GPS dead all the way: by the clock, a little early", near(r, 26.5, 0.1), r);
        r = ride(nerul(), 5, m -> m < 11, 10, 0); ok("5 min late, GPS lost after Airoli: last fix carries the delay, early not late", near(r, 31.5, 0.1) && r < 32, r);
        WakeLogic th = new WakeLogic("99520@2", T, T + 30 * MIN, 2, line(), false);
        r = ride(th, 0, m -> true, 10, 0);       ok("coming back: Thane 2 min before", near(r, 28, 0.1), r);
        r = ride(nerul(), 0, m -> true, 10, 27.5); ok("opened after Juinagar, GPS: at once", near(r, 27.5, 0.01), r);
        r = ride(nerul(), 0, m -> false, 10, 27.5); ok("opened after Juinagar, no GPS: at once", near(r, 27.5, 0.01), r);
        WakeLogic w = nerul(); r = ride(w, 0, m -> false, 10, 34);  ok("armed 4 min after arrival, no GPS: never", Double.isNaN(r) && w.done, w.why);
        w = nerul(); r = ride(w, 0, m -> true, 10, 30.5); ok("armed at the Nerul platform, GPS: never", Double.isNaN(r) && w.done, w.why);
        w = nerul(); r = ride(w, 0, m -> true, 1500, 0); ok("only coarse fixes (1.5 km): ignored, clock rings", near(r, 26.5, 0.1), r);
        w = nerul(); double[] end = pos(30, 0); boolean early = false;
        for (int i = 0; i < 12; i++) early |= w.fix(end[0], end[1], 1500, T + 2 * MIN + i * 5000, T + 2 * MIN + i * 5000);
        ok("coarse fixes at Nerul in minute 2 don't ring or end it", !early && !w.done, w.why);
        w = nerul(); double[] p28 = pos(28, 0);
        ok("never in the first half: a good fix 2 min from Nerul at minute 10 doesn't ring", !w.fix(p28[0], p28[1], 10, T + 10 * MIN, T + 10 * MIN) && !w.done, w.why);
        // duplicate arm calls: same id refreshes, never rings twice; an id that already rang stays silent after a restart
        Set<String> rang = new HashSet<>(); WakeLogic cur = null; int rings = 0;
        for (long t = T; t <= T + 40 * MIN; t += 5000) {
            if ((t - T) % MIN == 0) cur = WakeLogic.arm(cur, "99001@1", T, T + 30 * MIN, 3, line(), rang, t);    // the page re-sends every minute
            double[] p = pos(Math.min(30, (t - T) / (double) MIN), 0);
            if (cur.fix(p[0], p[1], 10, t, t)) { rings++; rang.add(cur.id); }
        }
        ok("re-armed every minute: rang exactly once", rings == 1, rings);
        cur = WakeLogic.arm(null, "99001@1", T, T + 30 * MIN, 3, line(), rang, T + 28 * MIN);
        ok("activity recreated, same id armed again after it rang: silent", !cur.step(T + 28 * MIN) && cur.done, cur.why);
        cur = WakeLogic.arm(cur, "99001@1", T, T + 38 * MIN, 3, line(), rang, T + 29 * MIN);
        ok("a later delay for a rung id: still silent", !cur.step(T + 36 * MIN), cur.why);
        // page refresh with a delay while hidden-GPS is fresh doesn't undo the fix's estimate
        w = nerul(); double[] p20 = pos(20, 0); w.fix(p20[0], p20[1], 10, T + 25 * MIN, T + 25 * MIN);     // 5 min late at minute 25
        w.update(T + 30 * MIN, 3, null, T + 25 * MIN + 1000);
        ok("fresh fix beats the page's older on-time arrival", w.estAt == T + 35 * MIN, (w.estAt - T) / (double) MIN);
        // got off / never boarded: good fixes 1 km off the line for 3 min cancel it
        w = nerul(); boolean any = false;
        for (int i = 0; i <= 40; i++) { long t = T + 16 * MIN + i * 5000; double[] q = pos(16, 0); any |= w.fix(q[0], q[1] + 0.012, 10, t, t); }
        ok("off the line 3 min: cancelled, no ring", !any && w.away && !w.step(T + 27 * MIN), w.why);
        { double[] q = pos(24, 0); w.fix(q[0], q[1], 10, T + 24 * MIN, T + 24 * MIN); ok("back on the line: rings after all", w.step(T + 27 * MIN + 30000), w.why); }
        w = nerul(); any = false;            // the cab to the station and the walk in: 10 min off the line before it leaves, then the ride
        for (long t = T - 12 * MIN; t < T - MIN; t += 5000) { double[] q = pos(0, 0); any |= w.fix(q[0] + 0.02, q[1], 10, t, t); }
        r = ride(w, 0, m -> true, 10, 0); ok("armed on the way to the station: still rings on the ride", !any && near(r, 27, 0.1), r);
        w = nerul(); r = ride(w, 0, m -> m > 1, 10, 0); ok("first minute without GPS: rings", near(r, 27, 0.1), r);
        System.out.println(bad == 0 ? "PASS" : "FAIL"); System.exit(bad);
    }
}
