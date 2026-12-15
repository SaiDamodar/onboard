package home.sai.nerul;
/** Clicks must be knocks, not notes: short, and with no single pitch standing out. javac Clicks.java ClicksTest.java; java home.sai.nerul.ClicksTest */
public class ClicksTest {
    static int bad = 0;
    static void ok(String w, boolean c) { if (!c) bad++; System.out.println((c ? "ok   " : "BAD  ") + w); }
    /** share of the energy above 700 Hz that sits in its strongest 1/12-octave band: 1 = a pure note */
    static double tone(short[] p) {
        double tot = 0, best = 0;
        for (double f = 700; f < 12000; f *= Math.pow(2, 1 / 12.0)) {
            double e = 0; for (int j = -2; j <= 2; j++) { double w = 2 * Math.PI * f * Math.pow(2, j / 60.0) / Clicks.SR, c = 0, s = 0; for (int i = 0; i < p.length; i++) { c += p[i] * Math.cos(w * i); s += p[i] * Math.sin(w * i); } e += (c * c + s * s) * f; }
            tot += e; best = Math.max(best, e);
        }
        return best / tot;
    }
    /** ms after which less than 5 % of the energy is left */
    static double len(short[] p) { double e = 0, s = 0; for (short v : p) e += (double) v * v; for (int i = 0; i < p.length; i++) { s += (double) p[i] * p[i]; if (s > e * .95) return i * 1000.0 / Clicks.SR; } return 0; }
    public static void main(String[] a) {
        short[] old = new short[Clicks.SR * 88 / 1000]; for (int i = 0; i < old.length; i++) { double t = (double) i / Clicks.SR; old[i] = (short) (14000 * (.7 * Math.sin(2 * Math.PI * 2300 * t) + .3 * Math.sin(2 * Math.PI * 900 * t)) * Math.exp(-t / .01)); }
        double was = tone(old); System.out.printf("old tick: tone %.2f, %.0f ms%n", was, len(old));
        for (String k : Clicks.KINDS) {
            short[] p = Clicks.render(k); int peak = 0; for (short v : p) peak = Math.max(peak, Math.abs(v)); double t = tone(p), l = len(p);
            System.out.printf("%-7s tone %.2f, %.0f ms, peak %d%%%n", k, t, l, peak * 100 / 32767);
            ok(k + ": no note in it", t < was * .45); ok(k + ": loud enough, no overflow", peak > 13000);
            if (k.startsWith("tick") || k.equals("tap") || k.equals("up")) ok(k + ": over quickly", l < 24);
        }
        System.out.println(bad == 0 ? "PASS" : "FAIL"); System.exit(bad);
    }
}
