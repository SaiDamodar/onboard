package home.sai.nerul;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.util.ArrayDeque;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What the phone saw while the page was hidden: location and motion samples, in memory plus a private file
 * (filesDir/tripbuf.jsonl, one JSON object per line) so a killed service/process does not lose the trip so far.
 * The page empties it with Native.drain() when the app comes back.
 *
 * Thread-safe: every public method takes the one lock; file work runs on one background thread in submission
 * order, and is always submitted while the lock is held, so the file never disagrees with memory about the order.
 * Privacy: lives in the app's private storage only; never logged, never uploaded.
 */
final class TripBuffer {
    static final int CAP = 4000;             // 3 h: a fix every 5 s and motion every 10 s = 3240
    static final long LOC_EVERY_MS = 4500;      // "at most every 5 s", with room for provider timing jitter
    static final float POOR_ACC = 300f;
    static final long POOR_WINDOW_MS = 60_000;

    private final Object lock = new Object();
    private final ArrayDeque<String> items = new ArrayDeque<>();
    private final File file;
    private final ExecutorService io = Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r, "trip-buffer"); t.setDaemon(true); return t; });
    private int fileLines = 0;
    private long lastLocT = 0;     // epoch ms of the last location kept
    private float lastLocAcc = Float.MAX_VALUE;
    private String lastLocLine = null;
    private long lastGoodT = 0;    // epoch ms of the last fix that was 300 m or better

    TripBuffer(File dir) {
        file = new File(dir, "tripbuf.jsonl");
        load();
    }

    private void load() {      // constructor only, before any other thread can see this object
        if (!file.exists()) return;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(file), "UTF-8"))) {
            String s;
            while ((s = r.readLine()) != null) {
                if (s.startsWith("{\"k\":\"") && s.endsWith("}")) { items.addLast(s); if (items.size() > CAP) items.pollFirst(); }
            }
        } catch (Exception ignored) { }
        fileLines = items.size();
    }

    /** returns true if kept */
    boolean addLoc(double lat, double lng, float acc, float speed, long t) {
        synchronized (lock) {
            boolean good = acc <= POOR_ACC;
            if (!good && t - lastGoodT < POOR_WINDOW_MS && t >= lastGoodT) return false;   // rough fix while a decent one is recent
            if (t - lastLocT < LOC_EVERY_MS && t >= lastLocT) {
                // a second source inside the 5 s gate: only a clearly better fix replaces the one we kept (still the newest item)
                if (lastLocLine != null && lastLocLine == items.peekLast() && acc < lastLocAcc * 0.5f) items.pollLast();
                else return false;
            }
            String line = String.format(Locale.US, "{\"k\":\"g\",\"lat\":%.6f,\"lng\":%.6f,\"acc\":%.1f,\"speed\":%.2f,\"t\":%d}", lat, lng, acc, speed, t);
            lastLocLine = line; lastLocT = t; lastLocAcc = acc;
            if (good) lastGoodT = t;
            add(line);
            return true;
        }
    }

    /** no rate gate, no poor-fix rule: used for samples that arrive while the page is waiting for its drain, so none are thinned */
    void addLocRaw(double lat, double lng, float acc, float speed, long t) {
        synchronized (lock) {
            lastLocLine = null;
            add(String.format(Locale.US, "{\"k\":\"g\",\"lat\":%.6f,\"lng\":%.6f,\"acc\":%.1f,\"speed\":%.2f,\"t\":%d}", lat, lng, acc, speed, t));
        }
    }

    void addMotion(double rms, int steps, long t) {
        synchronized (lock) {
            add(String.format(Locale.US, "{\"k\":\"m\",\"rms\":%.4f,\"steps\":%d,\"t\":%d}", rms, steps, t));
        }
    }

    private void add(final String line) {      // lock held
        items.addLast(line);
        while (items.size() > CAP) items.pollFirst();
        fileLines++;
        if (fileLines > CAP * 2) {              // file has grown well past the cap: rewrite it from memory
            final String all = joinLines();
            fileLines = items.size();
            io.execute(() -> write(all, false));
        } else io.execute(() -> write(line + "\n", true));
    }

    private String joinLines() { StringBuilder b = new StringBuilder(); for (String s : items) b.append(s).append('\n'); return b.toString(); }

    private void write(String data, boolean append) {
        try (FileOutputStream o = new FileOutputStream(file, append)) { o.write(data.getBytes("UTF-8")); } catch (Exception ignored) { }
    }

    /** oldest first, then empty. "[]" when nothing. */
    String drain() {
        synchronized (lock) {
            StringBuilder b = new StringBuilder("[");
            boolean first = true;
            for (String s : items) { if (!first) b.append(','); b.append(s); first = false; }
            b.append(']');
            items.clear(); fileLines = 0; lastLocLine = null;
            io.execute(() -> { try { file.delete(); } catch (Exception ignored) { } });
            return b.toString();
        }
    }

    int size() { synchronized (lock) { return items.size(); } }
}
