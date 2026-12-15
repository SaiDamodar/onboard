package home.sai.nerul;

import java.util.Random;

/**
 * Synthetic checks for StepCounter. Run:
 *   javac -d /tmp/sc src/home/sai/nerul/StepCounter.java test/StepCounterTest.java && java -cp /tmp/sc home.sai.nerul.StepCounterTest
 * (from android/). Exit code 1 if any case fails.
 */
public class StepCounterTest {
    static final int HZ = 50;
    static final Random R = new Random(7);
    static int fails = 0;

    interface Sig { double[] at(double t); }   // acceleration xyz, gravity removed, m/s2

    static double pulse(double t, double centre, double width) { double d = (t - centre) / width; return Math.exp(-d * d); }

    /** footfalls at `hz` per second: sharp impact, small rebound, stride sway at half rate; timing/amplitude jitter like a real gait */
    static Sig walking(double hz, double amp) {
        final int N = 400; final double[] ft = new double[N], fa = new double[N];
        double t = 0.3;
        for (int i = 0; i < N; i++) { ft[i] = t; fa[i] = amp * (0.85 + 0.3 * R.nextDouble()); t += (1 / hz) * (0.95 + 0.1 * R.nextDouble()); }
        return tt -> {
            double v = 0; for (int i = 0; i < N; i++) if (Math.abs(tt - ft[i]) < 0.3) v += fa[i] * pulse(tt, ft[i], 0.04) - 0.3 * fa[i] * pulse(tt, ft[i] + 0.12, 0.06);
            double sway = 0.8 * Math.sin(2 * Math.PI * hz / 2 * tt);
            return new double[]{0.4 * v + sway * 0.4 + 0.1 * R.nextGaussian(), 0.3 * v + 0.1 * R.nextGaussian(), v + 0.1 * R.nextGaussian()};
        };
    }
    static Sig standing() { return tt -> new double[]{0.04 * R.nextGaussian(), 0.04 * R.nextGaussian(), 0.04 * R.nextGaussian()}; }
    /** train: broadband 8-18 Hz hum (rms ~0.6), slow sway, rare random jolts at points */
    static Sig train() {
        final double[] f = {8.3, 11.7, 14.2, 17.9}, ph = {0.3, 1.1, 2.0, 4.4};
        final double[] jolt = new double[40]; double t = 2; for (int i = 0; i < jolt.length; i++) { t += 2 + 8 * R.nextDouble(); jolt[i] = t; }
        return tt -> {
            double h = 0; for (int i = 0; i < f.length; i++) h += 0.45 * Math.sin(2 * Math.PI * f[i] * tt + ph[i]);
            double j = 0; for (double c : jolt) if (Math.abs(tt - c) < 0.5) j += 3.5 * pulse(tt, c, 0.05);
            double sway = 0.5 * Math.sin(2 * Math.PI * 0.35 * tt);
            return new double[]{h + sway + 0.2 * R.nextGaussian(), 0.6 * h + j + 0.2 * R.nextGaussian(), 0.8 * h + 0.5 * j + 0.2 * R.nextGaussian()};
        };
    }
    /** auto rickshaw: engine 25 Hz + 50 Hz (aliased by the sensor), many random bumps of 2-6 m/s2 about 1.5 per second */
    static Sig auto() {
        final int N = 400; final double[] bt = new double[N], ba = new double[N]; double t = 0;
        for (int i = 0; i < N; i++) { t += -Math.log(1 - R.nextDouble()) / 1.5 + 0.15; bt[i] = t; ba[i] = 2 + 4 * R.nextDouble(); }
        return tt -> {
            double e = 0.9 * Math.sin(2 * Math.PI * 23 * tt) + 0.6 * Math.sin(2 * Math.PI * 41 * tt + 1);
            double b = 0; for (int i = 0; i < N; i++) if (Math.abs(tt - bt[i]) < 0.3) b += ba[i] * pulse(tt, bt[i], 0.05);
            return new double[]{e + 0.2 * R.nextGaussian(), 0.5 * b + 0.3 * e, b + 0.2 * R.nextGaussian()};
        };
    }
    /** hard train case: soft rail joints at a regular 1.6 Hz but weak (1.5 m/s2 raw) */
    static Sig trainJoints() {
        Sig base = train();
        return tt -> { double[] a = base.at(tt); double ph = (tt * 1.6) % 1.0; double j = 1.5 * pulse(ph, 0.5, 0.03); a[2] += j; return a; };
    }
    static Sig concat(final Sig a, final double switchAt, final Sig b) { return tt -> tt < switchAt ? a.at(tt) : b.at(tt - switchAt); }

    /** steps summed over seconds [from, to) of the signal, windows closed every 2 s like Sensors does */
    static int run(Sig s, double from, double to, int[] perWindow) {
        StepCounter c = new StepCounter();
        int total = 0, w = 0;
        double next = 2.0;
        for (long i = 0; i < (long) (to * HZ); i++) {
            double t = i / (double) HZ; long ms = Math.round(t * 1000) + 5_000_000L;
            double[] a = s.at(t);
            c.add(ms, a[0], a[1], a[2]);
            if (t + 1e-9 >= next) {
                int st = c.closeWindow(ms); next += 2.0;
                if (t >= from) { total += st; if (perWindow != null && w < perWindow.length) perWindow[w++] = st; }
            }
        }
        return total;
    }

    static void expect(String name, boolean ok, String detail) {
        System.out.println((ok ? "PASS " : "FAIL ") + name + "  " + detail);
        if (!ok) fails++;
    }
    static void between(String name, int v, int lo, int hi) { expect(name, v >= lo && v <= hi, v + " (want " + lo + ".." + hi + ")"); }

    public static void main(String[] args) {
        double secs = 60;
        // walking: truth = secs*hz steps, minus the ~1.5 s the chain needs to establish
        for (double hz : new double[]{1.5, 1.9, 2.4}) {
            int truth = (int) Math.round((secs - 2.0) * hz);
            between("walk " + hz + " Hz", run(walking(hz, 4.0), 0, secs, null), (int) (truth * 0.85), (int) (secs * hz * 1.1));
        }
        between("walk gentle (hand, 2.2 m/s2 impacts)", run(walking(1.8, 2.2), 0, secs, null), (int) (58 * 1.8 * 0.8), (int) (secs * 1.8 * 1.1));
        between("standing", run(standing(), 0, secs, null), 0, 0);
        for (int k = 0; k < 5; k++) between("train hum+jolts #" + k, run(train(), 0, secs * 2, null), 0, 0);
        for (int k = 0; k < 5; k++) between("auto engine+bumps #" + k, run(auto(), 0, secs * 2, null), 0, 2);
        between("train with weak regular rail joints", run(trainJoints(), 0, secs, null), 0, 0);
        between("too slow 1.0 Hz shuffle", run(walking(1.0, 4.0), 0, secs, null), 0, 0);
        between("too fast 3.4 Hz", run(walking(3.4, 4.0), 0, secs, null), 0, 0);
        // transitions: 30 s train then 30 s walking; walking then train
        int[] w = new int[60];
        run(concat(train(), 30, walking(1.9, 4.0)), 0, 60, w);
        int before = 0, after = 0; for (int i = 0; i < 14; i++) before += w[i]; for (int i = 17; i < 29; i++) after += w[i];
        between("train->walk: steps while still on train", before, 0, 0);
        between("train->walk: steps once walking (24 s)", after, (int) (24 * 1.9 * 0.8), (int) (24 * 1.9 * 1.1));
        int[] w2 = new int[60];
        run(concat(walking(1.9, 4.0), 30, auto()), 0, 60, w2);
        int tail = 0; for (int i = 17; i < 29; i++) tail += w2[i];
        between("walk->auto: steps 4 s+ after getting in", tail, 0, 2);
        System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
