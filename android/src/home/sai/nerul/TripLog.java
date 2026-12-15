package home.sai.nerul;

import android.content.Context;

import java.io.BufferedWriter;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Comparator;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Native.log(line): appends one line to getExternalFilesDir("logs")/trip-YYYY-MM-DD.jsonl (phone's local date).
 * One background thread does all the file work. Never throws. Lines over 4 KB are dropped.
 * Keeps 30 days and 20 MB in total; pruned when first used and again whenever the date rolls over.
 * The files hold his location: app-specific storage only, no uploads, nothing goes to logcat.
 */
final class TripLog {
    static final int MAX_LINE = 4096;
    static final long MAX_TOTAL = 20L * 1024 * 1024;
    static final int KEEP_DAYS = 30;

    private final File dir;
    private final ThreadPoolExecutor io = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(4000),
        r -> { Thread t = new Thread(r, "trip-log"); t.setDaemon(true); return t; }, new ThreadPoolExecutor.DiscardPolicy());
    // touched only on the io thread:
    private String openDay = null;
    private BufferedWriter out = null;
    private String prunedDay = null;

    TripLog(Context c) {
        File d = null;
        try { File base = c.getExternalFilesDir("logs"); if (base != null) d = base; } catch (Exception ignored) { }
        if (d == null) d = new File(c.getFilesDir(), "logs");     // no shared storage on this phone: private internal folder instead
        dir = d;
        try { io.execute(() -> prune(today())); } catch (RejectedExecutionException ignored) { }
    }

    void log(final String line) {
        try {
            if (line == null || line.isEmpty()) return;
            if (line.length() > MAX_LINE || line.getBytes("UTF-8").length > MAX_LINE) return;
            final String one = line.replace('\n', ' ').replace('\r', ' ');
            io.execute(() -> append(one));
        } catch (Throwable ignored) { }
    }

    private static String today() { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()); }

    private void append(String line) {
        try {
            String day = today();
            if (!day.equals(openDay) || out == null) {
                close();
                dir.mkdirs();
                out = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(new File(dir, "trip-" + day + ".jsonl"), true), "UTF-8"));
                openDay = day;
            }
            if (!day.equals(prunedDay)) prune(day);
            File f = new File(dir, "trip-" + day + ".jsonl");
            if (f.length() > MAX_TOTAL) return;          // one runaway day cannot fill the disk
            out.write(line); out.write('\n'); out.flush();
        } catch (Throwable e) { close(); }
    }

    private void close() { try { if (out != null) out.close(); } catch (Throwable ignored) { } out = null; openDay = null; }

    private void prune(String day) {
        prunedDay = day;
        try {
            File[] fs = dir.listFiles((d, n) -> n.startsWith("trip-") && n.endsWith(".jsonl"));
            if (fs == null) return;
            Arrays.sort(fs, Comparator.comparing(File::getName));          // names sort by date: oldest first
            Calendar c = Calendar.getInstance(); c.add(Calendar.DAY_OF_YEAR, -KEEP_DAYS);
            String oldest = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(c.getTime());
            long total = 0;
            for (File f : fs) total += f.length();
            for (File f : fs) {
                String d = f.getName().substring(5, f.getName().length() - 6);
                boolean tooOld = d.compareTo(oldest) < 0, tooBig = total > MAX_TOTAL && !d.equals(day);
                if (tooOld || tooBig) { long len = f.length(); if (f.delete()) total -= len; }
            }
        } catch (Throwable ignored) { }
    }
}
