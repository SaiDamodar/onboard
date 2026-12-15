package home.sai.nerul;

import java.util.ArrayDeque;
import java.util.Iterator;

/**
 * Walking steps from acceleration peaks. Plain Java, no Android imports (tested by android/test/StepCounterTest.java).
 *
 * Feed every accelerometer sample (gravity already removed) with add(); call closeWindow() at the end of each
 * window (2 s in the app) and it returns the steps that fell inside that window.
 *
 * How a peak becomes a step:
 *  1. magnitude of the acceleration, low-passed (~5 Hz): engine and rail hum (>8 Hz) are smoothed away
 *  2. local maximum above PEAK_MIN, at least 300 ms after the previous one (a bigger one inside 300 ms replaces it)
 *  3. the last 6 s of peaks must look like walking: at least 5 peaks, 75 % of the gaps between them within
 *     385..715 ms (1.4..2.6 steps per second) and those gaps nearly equal (spread under 15 %).
 *     A jolting auto or a rattling train fails on that: bumps come at random gaps or too weak to pass step 2.
 * Steps are only counted once the chain has 5 peaks, so the first ~2 s of a walk is not counted.
 */
final class StepCounter {
    static final double TAU_MS = 30;            // low-pass time constant
    static final double PEAK_MIN = 1.2;         // m/s2 on the smoothed magnitude
    static final long GAP_MS = 300, HIST_MS = 6000, INT_MIN_MS = 385, INT_MAX_MS = 715, WINDOW_MS = 2000;
    static final double IN_BAND = 0.75, MAX_CV = 0.15;

    private static final class Peak { final long t; double a; Peak(long t, double a) { this.t = t; this.a = a; } }
    private final ArrayDeque<Peak> peaks = new ArrayDeque<>();
    private boolean init;
    private long lastT;
    private final double[] sv = new double[3];   // last three smoothed samples, oldest first; sv[1] is the candidate
    private final long[] st = new long[3];
    private int have;
    private double s;

    void reset() { peaks.clear(); init = false; have = 0; }

    void add(long tMs, double x, double y, double z) {
        double m = Math.sqrt(x * x + y * y + z * z);
        if (init && tMs <= lastT) return;                       // duplicate or clock going backwards
        if (!init || tMs - lastT > 250) { s = m; have = 0; init = true; }   // first sample or a gap (sleep): start the filter fresh
        else { double dt = tMs - lastT; s += (m - s) * dt / (TAU_MS + dt); }
        lastT = tMs;
        sv[0] = sv[1]; sv[1] = sv[2]; sv[2] = s;
        st[0] = st[1]; st[1] = st[2]; st[2] = tMs;
        if (have < 3) have++;
        if (have == 3 && sv[1] >= sv[0] && sv[1] > sv[2] && sv[1] >= PEAK_MIN) peak(st[1], sv[1]);
    }

    private void peak(long t, double a) {
        Peak last = peaks.peekLast();
        if (last != null && t - last.t < GAP_MS) {
            if (a > last.a) { peaks.pollLast(); peaks.addLast(new Peak(t, a)); }   // same footfall, keep the stronger sample
            return;
        }
        peaks.addLast(new Peak(t, a));
    }

    /** Steps in the window that ends at nowMs (the last WINDOW_MS). */
    int closeWindow(long nowMs) {
        while (!peaks.isEmpty() && peaks.peekFirst().t < nowMs - HIST_MS) peaks.pollFirst();
        int n = peaks.size();
        if (n < 5) return 0;
        long prev = -1; int gaps = 0, ok = 0; double sum = 0, sumSq = 0;
        for (Peak p : peaks) {
            if (prev >= 0) {
                long g = p.t - prev; gaps++;
                if (g >= INT_MIN_MS && g <= INT_MAX_MS) { ok++; sum += g; sumSq += (double) g * g; }
            }
            prev = p.t;
        }
        if (ok < 4 || ok < IN_BAND * gaps) return 0;
        double mean = sum / ok, var = Math.max(0, sumSq / ok - mean * mean);
        if (Math.sqrt(var) / mean > MAX_CV) return 0;
        int steps = 0;
        for (Iterator<Peak> it = peaks.iterator(); it.hasNext(); ) {
            long t = it.next().t;
            if (t > nowMs - WINDOW_MS && t <= nowMs) steps++;
        }
        return steps;
    }
}
