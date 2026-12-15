package home.sai.nerul;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.Manifest;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;

/**
 * Foreground service (type location) that keeps the Tracker (GPS + motion) running while the app is hidden.
 * It owns no listeners itself: it only tells Tracker "a trip is on", so activity and service never double up.
 * Started only by Main.Bridge.trip(true) while the activity is in front. START_NOT_STICKY: if the system kills it,
 * it stays dead until the page (back in front) calls Native.trip(true) again; what it buffered is in the file.
 * Ends on: notification Stop, Native.trip(false), 3 h without a renewal, task removal, or a failed start.
 */
public class TripService extends Service {
    static final String ACTION_START = "home.sai.nerul.TRIP_START", ACTION_STOP = "home.sai.nerul.TRIP_STOP";
    static final long MAX_IDLE_MS = 3 * 3600 * 1000L;
    private static final int NOTE_ID = 41;
    private static final String CHANNEL = "trip";

    private static volatile TripService inst;
    private static volatile long deadline;          // SystemClock.elapsedRealtime(): keeps counting through sleep
    private static volatile long stoppedAt;         // elapsedRealtime of a Stop tap in the notification; trip(true) is ignored for STOP_IGNORE_MS after it
    static final long STOP_IGNORE_MS = 2 * 3600 * 1000L;
    private static volatile long startingAt;        // a start was requested and the service is not up yet: don't ask the system again

    private final Handler h = new Handler(Looper.getMainLooper());
    private final Runnable expiry = new Runnable() {
        @Override public void run() {
            long left = deadline - SystemClock.elapsedRealtime();
            if (left <= 0) shutdown(); else h.postDelayed(this, left);
        }
    };

    static boolean running() { return inst != null; }
    static boolean userStopped() { return stoppedAt != 0 && SystemClock.elapsedRealtime() - stoppedAt < STOP_IGNORE_MS; }
    static void clearUserStopped() { stoppedAt = 0; }
    /** true if a start request is already in flight (under 10 s old); otherwise marks one as in flight and returns false */
    static boolean startInFlight() {
        long now = SystemClock.elapsedRealtime();
        if (inst == null && startingAt != 0 && now - startingAt < 10_000) return true;
        startingAt = now; cancelStart = false;
        return false;
    }

    /** The page is still alive and still on the trip: push the 3 h limit out. False if no service is running. */
    static boolean renew() {
        if (inst == null) return false;
        deadline = SystemClock.elapsedRealtime() + MAX_IDLE_MS;
        return true;
    }

    /** Called on the main thread from the Tracker's callbacks, so a deadline is honoured even if the handler was starved by sleep. */
    static void expireIfDue() {
        TripService s = inst;
        if (s != null && SystemClock.elapsedRealtime() >= deadline) s.shutdown();
    }

    private static volatile boolean cancelStart;     // stop asked while a start was still on its way
    static void stop() { TripService s = inst; if (s != null) s.h.post(s::shutdown); else if (startingAt != 0) cancelStart = true; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stoppedAt = SystemClock.elapsedRealtime();
            // this start may itself be a startForegroundService() on some paths: satisfy it, then leave
            try { startForeground(NOTE_ID, note()); } catch (RuntimeException ignored) { }
            shutdown();
            return START_NOT_STICKY;
        }
        boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        try {
            if (!fine && !coarse) throw new SecurityException("no location permission");
            Notification n = note();
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTE_ID, n);
        } catch (RuntimeException e) {     // SecurityException, ForegroundServiceStartNotAllowedException (an IllegalStateException), anything the OS refuses
            stopSelf();
            return START_NOT_STICKY;
        }
        inst = this;
        startingAt = 0;
        locOff = false;
        getSharedPreferences("ota", MODE_PRIVATE).edit().putBoolean("svcTry", false).apply();      // it runs: no need for the safety switch (Main.onCreate)
        if (cancelStart) { cancelStart = false; shutdown(); return START_NOT_STICKY; }
        deadline = SystemClock.elapsedRealtime() + MAX_IDLE_MS;
        h.removeCallbacks(expiry);
        h.postDelayed(expiry, MAX_IDLE_MS);
        Tracker.get(this).setTrip(true);
        return START_NOT_STICKY;
    }

    private void shutdown() {
        h.removeCallbacks(expiry);
        Tracker.get(this).setTrip(false);      // removes the listeners unless the page is in front and still wants them
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (RuntimeException ignored) { }
        stopSelf();
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        // Swiping the app away is "I'm done": stop. Keeping a location-tracking service alive after that would surprise
        // him, nothing is left to renew it or read it, and many phones kill the process on swipe anyway.
        // The buffer stays on disk, so the next launch's drain() still returns what was seen.
        shutdown();
    }

    @Override public void onDestroy() {
        h.removeCallbacks(expiry);
        if (inst == this) { inst = null; Tracker.get(this).setTrip(false); }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }

    private static volatile boolean locOff;
    /** main thread, from Tracker: the phone's location switch changed during the trip. In a pocket: two short buzzes, once per switch-off. */
    static void location(boolean on, boolean front) {
        TripService s = inst; if (s == null || locOff == !on) return;
        locOff = !on;
        try { ((NotificationManager) s.getSystemService(Context.NOTIFICATION_SERVICE)).notify(NOTE_ID, s.note()); } catch (RuntimeException ignored) { }
        if (!on && !front && !Wake.isRinging()) try { ((android.os.Vibrator) s.getSystemService(Context.VIBRATOR_SERVICE)).vibrate(android.os.VibrationEffect.createWaveform(new long[]{0, 120, 120, 120}, -1)); } catch (RuntimeException ignored) { }
    }

    private Notification note() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Trip tracking", NotificationManager.IMPORTANCE_LOW);
            c.setSound(null, null); c.enableVibration(false); c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        int imm = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, Main.class), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, TripService.class).setAction(ACTION_STOP), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat).setContentTitle("Onboard").setContentText(locOff ? "Location is off. Tap to turn it on" : "Following your trip")
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(locOff ? PendingIntent.getActivity(this, 2, new Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS), PendingIntent.FLAG_UPDATE_CURRENT | imm) : open)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat), "Stop", stop).build());
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }
}
