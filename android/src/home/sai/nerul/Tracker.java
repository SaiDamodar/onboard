package home.sai.nerul;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The one owner of the location listener and the motion sensors, shared by the activity and TripService, so
 * the two never register the same sources twice and a fix is never delivered twice.
 *
 * Wanted while: the page asked for GPS and the activity is in front (live != null), OR a trip service is running (trip).
 *   live != null : every fix/motion/cell goes straight to the page as onGps/onMotion/onCells, as it always did.
 *   live == null : (hidden, trip running) fixes and motion summaries go to the TripBuffer for Native.drain().
 * Nothing wanted: all listeners are removed.
 *
 * Threading: setLive/setTrip/setGpsRate/refresh and every callback run on the main thread (Looper passed explicitly
 * to requestLocationUpdates). The buffer has its own lock, so drain() may be called from any thread.
 * Privacy: coordinates are never logged.
 */
final class Tracker implements LocationListener, Sensors.Sink {
    interface Live { void js(String code); }

    private static Tracker inst;
    static synchronized Tracker get(Context c) {
        if (inst == null) inst = new Tracker(c.getApplicationContext());
        return inst;
    }

    static final long HIDDEN_MIN_MS = 5000, MOTION_EVERY_MS = 10_000;

    private final Context ctx;
    private final TripBuffer buffer;
    private LocationManager lm;
    private Sensors sensors;
    private volatile Live live;
    private boolean trip, running;
    private int gpsMs = 2000;
    private int regGps = -1, regNet = -1;       // intervals currently registered
    // hidden-mode motion summary
    private double mSq; private int mN, mSteps; private long mStart;

    private Tracker(Context c) {
        ctx = c;
        buffer = new TripBuffer(c.getFilesDir());
    }

    // Ordering: when the page comes back in front with samples still buffered, live samples are parked in the buffer
    // (same order, nothing thinned) until the page has called drain() once, so an older sample is never delivered after a newer one.
    // Safety: if the page never drains, live delivery resumes after HOLD_MAX_MS.
    private static final long HOLD_MAX_MS = 5000;
    private final Object gate = new Object();
    private boolean pendingDrain;
    private long holdSince;

    String drain() {
        synchronized (gate) { pendingDrain = false; return buffer.drain(); }
    }

    private boolean holding() {     // gate lock held
        if (pendingDrain && SystemClock.elapsedRealtime() - holdSince > HOLD_MAX_MS) pendingDrain = false;
        return pendingDrain;
    }

    // ---------- the trip ends by itself (the page is paused while hidden, so it cannot say so) ----------
    // Destinations live in memory only, never logged or written. Per destination: stop after he has been > 1 km away
    // during this service run and then stayed within 250 m for 3 min. Also stop if the phone has not moved > 300 m in 60 min.
    private static final float FAR_M = 1000, NEAR_M = 250, STILL_M = 300;
    private static final long NEAR_MS = 3 * 60_000L, STILL_MS = 60 * 60_000L;
    private volatile double[][] ends = new double[0][];
    private boolean[] farSeen = new boolean[0];
    private long[] nearSince = new long[0];
    private double anchorLat, anchorLng; private long anchorT; private boolean anchorSet, stopping;

    void setTripEnds(String json) {
        try {
            JSONArray a = new JSONArray(json);
            double[][] e = new double[a.length()][];
            for (int i = 0; i < e.length; i++) { JSONArray p = a.getJSONArray(i); e[i] = new double[]{p.getDouble(0), p.getDouble(1)}; }
            if (java.util.Arrays.deepEquals(e, ends)) return;     // the page may resend every minute: same list must not wipe the run's progress
            ends = e;
        } catch (Exception ignored) { ends = new double[0][]; }
        main.post(this::resetRun);
    }

    private final android.os.Handler main = new android.os.Handler(Looper.getMainLooper());

    private void resetRun() {
        int n = ends.length;
        farSeen = new boolean[n]; nearSince = new long[n]; java.util.Arrays.fill(nearSince, -1);
        anchorSet = false; stopping = false;
    }

    private void checkEnds(Location l) {      // main thread, only while a trip service runs
        if (stopping || l.getAccuracy() > TripBuffer.POOR_ACC) return;
        long now = l.getElapsedRealtimeNanos() / 1000000L;
        double lat = l.getLatitude(), lng = l.getLongitude();
        float[] d = new float[1];
        if (!anchorSet) { anchorLat = lat; anchorLng = lng; anchorT = now; anchorSet = true; }
        Location.distanceBetween(anchorLat, anchorLng, lat, lng, d);
        if (d[0] > STILL_M) { anchorLat = lat; anchorLng = lng; anchorT = now; }
        else if (now - anchorT >= STILL_MS) { stopping = true; TripService.stop(); return; }
        double[][] e = ends;
        if (farSeen.length != e.length) resetRun();
        for (int i = 0; i < e.length; i++) {
            Location.distanceBetween(lat, lng, e[i][0], e[i][1], d);
            if (d[0] > FAR_M) { farSeen[i] = true; nearSince[i] = -1; }
            else if (farSeen[i] && d[0] <= NEAR_M) {
                if (nearSince[i] < 0) nearSince[i] = now;
                else if (now - nearSince[i] >= NEAR_MS) { stopping = true; TripService.stop(); return; }
            } else nearSince[i] = -1;
        }
    }

    // ---------- what is wanted ----------
    void setLive(Live l) {
        boolean was = live != null;
        if (l != null && !was) {
            flushMotion();       // a half-built hidden summary must not leak into the next one
            synchronized (gate) { pendingDrain = buffer.size() > 0; holdSince = SystemClock.elapsedRealtime(); }
        }
        live = l;
        update();
        if (l != null && !was && running) {                // page just came (back) in front: hand it the newest remembered fix, then the state
            Location last = newestKnown();
            if (last != null) onLocationChanged(last);
            locationState();
        }
        if (sensors != null) sensors.setCells(l != null);
    }

    void setTrip(boolean on) { if (on && !trip) resetRun(); trip = on; if (!on) flushMotion(); update(); }

    void setGpsRate(int ms) { gpsMs = Math.max(1000, Math.min(60000, ms)); update(); motionWanted(); }
    // sitting at home or in the office with the app open (the page asked for slow GPS): the motion sensor has nothing to tell, leave it off
    private void motionWanted() { if (sensors == null || !running) return; if (live != null && !trip && gpsMs >= 15000) sensors.stop(); else { sensors.start(); sensors.setCells(live != null); } }

    boolean live() { return live != null; }

    private boolean permitted() {
        return ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void update() {
        boolean need = (live != null || trip) && permitted();
        if (!need) { if (running) stopListeners(); return; }
        if (!running) startListeners(); else reregisterIfRateChanged();
        motionWanted();
    }

    private String[] sources() {
        return Build.VERSION.SDK_INT >= 31
            ? new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.FUSED_PROVIDER}
            : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER};
    }

    private int gpsInterval() { return live != null ? gpsMs : (int) HIDDEN_MIN_MS; }   // hidden: always 5 s. The page is frozen then, so a slow rate it chose at home must not last the whole trip
    private int netInterval() { return Math.max(5000, gpsInterval()); }                                   // network and fused never faster than 5 s

    private void startListeners() {
        running = true;
        lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        if (sensors == null) sensors = new Sensors(ctx, this);
        sensors.start();
        sensors.setCells(live != null);
        register();
    }

    private void register() {
        regGps = gpsInterval(); regNet = netInterval();
        for (String p : sources()) {
            try { lm.requestLocationUpdates(p, LocationManager.GPS_PROVIDER.equals(p) ? regGps : regNet, 0, this, Looper.getMainLooper()); }
            catch (Exception ignored) { }      // not allowed or not on this phone
        }
        locationState();
    }

    private void reregisterIfRateChanged() {
        if (regGps == gpsInterval() && regNet == netInterval()) return;
        try { lm.removeUpdates(this); } catch (Exception ignored) { }
        register();
    }

    private void stopListeners() {
        running = false;
        if (sensors != null) sensors.stop();
        try { if (lm != null) lm.removeUpdates(this); } catch (Exception ignored) { }
        flushMotion();
        regGps = regNet = -1;
    }

    // ---------- fixes ----------
    private Location newestKnown() {
        Location last = null;
        for (String p : sources()) {
            try {
                Location k = lm.getLastKnownLocation(p);
                if (k != null && ageMs(k) < 10 * 60000L && (last == null || ageMs(k) < ageMs(last))) last = k;
            } catch (Exception ignored) { }
        }
        return last;
    }

    private static long ageMs(Location l) { return (SystemClock.elapsedRealtimeNanos() - l.getElapsedRealtimeNanos()) / 1000000L; }
    private static long fixTime(Location l) { return System.currentTimeMillis() - Math.max(0, ageMs(l)); }   // the phone's clock, as the page uses

    private void push(Location l) {
        Live lv = live;
        if (lv == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("lat", l.getLatitude()).put("lng", l.getLongitude()).put("acc", l.getAccuracy())
             .put("speed", l.hasSpeed() ? l.getSpeed() : -1).put("t", fixTime(l));
            lv.js("window.onGps&&onGps(" + o + ")");
        } catch (Exception ignored) { }
    }

    @Override public void onLocationChanged(Location l) {
        if (trip) checkEnds(l);
        Wake.get(ctx).fix(l.getLatitude(), l.getLongitude(), l.getAccuracy(), fixTime(l));     // the wake-up on the train, front or hidden (no-op unless armed)
        if (live != null) {
            synchronized (gate) {
                if (holding()) { buffer.addLocRaw(l.getLatitude(), l.getLongitude(), l.getAccuracy(), l.hasSpeed() ? l.getSpeed() : -1, fixTime(l)); return; }
            }
            push(l); return;
        }
        if (!trip) return;
        buffer.addLoc(l.getLatitude(), l.getLongitude(), l.getAccuracy(), l.hasSpeed() ? l.getSpeed() : -1, fixTime(l));
        TripService.expireIfDue();
    }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }
    @Override public void onProviderEnabled(String p) { locationState(); tripLocation(); }
    @Override public void onProviderDisabled(String p) { locationState(); tripLocation(); }
    private void tripLocation() { if (trip) TripService.location(locationOn(), live != null); }      // switched off mid-trip with the phone in a pocket: the notification says so

    private boolean locationOn() {
        boolean on = false;
        if (lm != null) for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER})
            try { on |= lm.isProviderEnabled(p); } catch (Exception ignored) { }
        return on;
    }
    private void locationState() {        // the phone's location switch is off: the page says so instead of waiting
        Live lv = live;
        if (lv == null || lm == null) return;
        boolean on = locationOn();
        lv.js("window.onGps&&onGps({off:" + !on + "})");
    }

    // ---------- motion ----------
    @Override public void motion(double rms, int steps, long t) {
        Live lv = live;
        if (lv != null) {
            synchronized (gate) { if (holding()) { buffer.addMotion(rms, steps, t); return; } }
            lv.js("window.onMotion&&onMotion({rms:" + String.format(java.util.Locale.US, "%.4f", rms) + ",steps:" + steps + ",t:" + t + "})");
            return;
        }
        if (!trip) return;
        if (mN == 0) mStart = t;
        mSq += rms * rms; mN++; mSteps += steps; lastMotionT = t;
        if (t - mStart >= MOTION_EVERY_MS) flushMotion(t);
        TripService.expireIfDue();
    }

    private long lastMotionT;
    private void flushMotion() { if (mN > 0) flushMotion(lastMotionT > 0 ? lastMotionT : System.currentTimeMillis()); }
    private void flushMotion(long t) {
        if (mN > 0) buffer.addMotion(Math.sqrt(mSq / mN), mSteps, t);
        mSq = 0; mN = 0; mSteps = 0; lastMotionT = 0;
    }

    @Override public void cells(String json) {
        Live lv = live;
        if (lv != null) lv.js("window.onCells&&onCells(" + json + ")");
    }
}
