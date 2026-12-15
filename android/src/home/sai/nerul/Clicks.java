package home.sai.nerul;

import java.util.Random;

/**
 * Mechanical sounds, no Android imports (tested by android/test/ClicksTest.java). Nothing here may ring like a note: every hit is a
 * noise knock a couple of milliseconds long through a few unrelated, heavily damped resonances (steel, plastic, case), over in ~15 ms.
 *   tick    a ratchet pawl: rides up the tooth, then snaps into the next one (two hits, 5 ms apart)
 *   tick3   the same with the spring wound tight; detent: the last tooth, heavy
 *   tap/up  a keyboard key going down (bottoming out) and coming back up
 *   select  a latch closing: click, then the bolt. rapido: a bolt racked back and home. warn: two dull knocks. arrive: a soft latch
 */
final class Clicks {
    static final int SR = 44100;
    static final String[] KINDS = {"tick", "tick3", "detent", "tap", "up", "select", "rapido", "warn", "arrive"};

    private final double[] b;
    private final Random r;
    private Clicks(int ms, int seed) { b = new double[SR * ms / 1000]; r = new Random(seed); }

    /** one knock at `at` ms: noise burst of `hit` ms into damped modes {Hz, decay ms, gain}, plus the bare contact noise */
    private Clicks hit(double at, double gain, double hit, double contact, double[]... modes) {
        int s = (int) (at * SR / 1000), n = b.length - s;
        double[] x = new double[Math.max(0, n)];
        for (int i = 0; i < x.length; i++) { double t = i * 1000.0 / SR; if (t > hit * 8) break; x[i] = (r.nextDouble() * 2 - 1) * Math.exp(-t / hit); }
        double prev = 0;
        for (int i = 0; i < x.length; i++) { b[s + i] += gain * contact * (x[i] - 0.6 * prev); prev = x[i]; }      // bright part of the contact
        for (double[] m : modes) {
            double w = 2 * Math.PI * m[0] / SR, q = Math.exp(-1000.0 / (m[1] * SR)), a1 = 2 * q * Math.cos(w), a2 = -q * q, y1 = 0, y2 = 0, k = m[2] * gain * (1 - q) * 6;
            for (int i = 0; i < x.length; i++) { double y = k * x[i] + a1 * y1 + a2 * y2; y2 = y1; y1 = y; b[s + i] += y; }
        }
        return this;
    }

    /** the weight behind it: one pushed half-swing of air, far too short to be a pitch */
    private Clicks thump(double at, double gain, double hz, double decay) {
        int s = (int) (at * SR / 1000);
        for (int i = 0; s + i < b.length; i++) { double t = (double) i / SR, f = hz * (1 + 0.9 * Math.exp(-t / 0.006)); b[s + i] += gain * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 1000 / decay); }
        return this;
    }

    private short[] out(double peak) {
        double m = 1e-9; for (double v : b) m = Math.max(m, Math.abs(v));
        int n = b.length, fade = SR / 250; short[] o = new short[n];
        for (int i = 0; i < n; i++) { double v = Math.tanh(b[i] / m * 1.5) / Math.tanh(1.5) * peak; if (i > n - fade) v *= (double) (n - i) / fade; o[i] = (short) Math.round(v * 32767); }
        return o;
    }

    private static double[] m(double hz, double ms, double g) { return new double[]{hz, ms, g}; }

    static short[] render(String k) {
        switch (k) {
            case "tick": return new Clicks(40, 3).hit(0, .30, .25, .5, m(4700, .8, .7), m(7300, .5, .5))
                .hit(5, 1, .45, .8, m(3150, 1.3, 1), m(5230, .9, .9), m(1270, 2.2, .7)).thump(5, .30, 210, 5).out(.80);
            case "tick3": return new Clicks(50, 4).hit(0, .35, .3, .5, m(4300, .9, .7), m(6900, .5, .5))
                .hit(6, 1, .55, .8, m(2680, 1.6, 1), m(4610, 1, .9), m(930, 2.8, .9)).thump(6, .55, 170, 8).out(.90);
            case "detent": return new Clicks(80, 5).hit(0, .4, .3, .6, m(4100, .9, .7))
                .hit(8, 1, .8, .8, m(2210, 1.9, 1), m(3890, 1.2, .8), m(640, 4, 1.1)).thump(8, .95, 125, 14).out(.98);
            case "tap": return new Clicks(50, 6).hit(0, 1, .6, .55, m(1830, 1.8, 1), m(3370, 1.1, .7), m(520, 3.6, 1.1)).thump(0, .65, 165, 9).out(.85);
            case "up": return new Clicks(35, 7).hit(0, 1, .35, .7, m(2950, 1.1, 1), m(5050, .7, .8), m(1150, 1.8, .5)).out(.45);
            case "select": return new Clicks(120, 8).hit(0, .6, .4, .7, m(3650, 1.1, 1), m(5900, .7, .6))
                .hit(22, 1, 1, .6, m(1540, 2.2, 1), m(2870, 1.4, .7), m(430, 5, 1.3)).thump(22, 1.2, 92, 22).out(1);
            case "rapido": return new Clicks(190, 9).hit(0, .8, .7, .8, m(2440, 1.8, 1), m(4380, 1.1, .8), m(910, 2, .6)).thump(0, .5, 150, 10)
                .hit(85, 1, 1, .7, m(1660, 1.6, .9), m(3120, 1.2, .9), m(410, 5, 1.2)).thump(85, 1.2, 95, 22).out(1);
            case "warn": return new Clicks(210, 10).hit(0, 1, 1, .25, m(610, 4, 1.2), m(1390, 2, .6)).thump(0, 1.1, 100, 16)
                .hit(120, .9, 1, .25, m(570, 4, 1.2), m(1310, 2, .6)).thump(120, 1, 92, 16).out(.9);
            default: return new Clicks(120, 11).hit(0, .5, .35, .6, m(3350, 1.1, 1), m(5600, .7, .6)).hit(48, .8, .7, .5, m(1720, 2, 1), m(540, 4, 1)).thump(48, .6, 130, 12).out(.7);
        }
    }
}
