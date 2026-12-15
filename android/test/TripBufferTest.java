package home.sai.nerul;
import java.io.File;
import java.nio.file.Files;
/** javac -d /tmp/x src/home/sai/nerul/TripBuffer.java test/TripBufferTest.java && java -cp /tmp/x home.sai.nerul.TripBufferTest */
public class TripBufferTest {
    static int bad = 0;
    static void ok(String w, boolean c, Object got) { if (!c) bad++; System.out.println((c ? "ok   " : "BAD  ") + w + (c ? "" : ": " + got)); }
    static int count(String s, String k) { int n = 0, i = 0; while ((i = s.indexOf(k, i)) >= 0) { n++; i += k.length(); } return n; }
    public static void main(String[] a) throws Exception {
        File d = Files.createTempDirectory("tb").toFile(); TripBuffer b = new TripBuffer(d); long t = 1797324000000L;
        ok("first fix is kept", b.addLoc(19.2, 72.9, 20, 1, t), b.size());
        ok("another 1 s later is not", !b.addLoc(19.2, 72.9, 20, 1, t + 1000), b.size());
        ok("5 s later is", b.addLoc(19.2, 72.9, 20, 1, t + 5000), b.size());
        ok("a rough one after a good one is not", !b.addLoc(19.2, 72.9, 900, 1, t + 11000), b.size());
        String s = b.drain(); ok("drain gives both, then empties", count(s, "\"k\":\"g\"") == 2 && b.drain().equals("[]"), s);
        for (int i = 0; i < 3 * 720; i++) { b.addLoc(19.2, 72.9, 20, 1, t + 20000 + i * 5000L); if (i % 2 == 0) b.addMotion(.3, 2, t + 20000 + i * 5000L); }
        s = b.drain(); ok("a whole 3 h trip fits, leaving home included", count(s, "\"k\":\"g\"") == 2160 && s.contains("" + (t + 20000)), count(s, "\"k\":\"g\""));
        b.addLoc(19.2, 72.9, 20, 1, t + 2e8 > 0 ? t + 200000000L : 0); Thread.sleep(300);
        ok("survives the process being killed", count(new TripBuffer(d).drain(), "\"k\":\"g\"") == 1, "lost");
        TripBuffer r = new TripBuffer(Files.createTempDirectory("tb").toFile()); ok("a rough fix is kept when it is all there is", r.addLoc(19.2, 72.9, 900, 1, t), r.size());
        System.out.println(bad == 0 ? "PASS" : "FAIL"); System.exit(bad);
    }
}
