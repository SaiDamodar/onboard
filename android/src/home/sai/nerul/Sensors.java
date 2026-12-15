package home.sai.nerul;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.telephony.CellIdentityGsm;
import android.telephony.CellIdentityLte;
import android.telephony.CellIdentityNr;
import android.telephony.CellIdentityWcdma;
import android.telephony.CellInfo;
import android.telephony.CellInfoGsm;
import android.telephony.CellInfoLte;
import android.telephony.CellInfoNr;
import android.telephony.CellInfoWcdma;
import android.telephony.TelephonyManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;

/**
 * The GPS-free signals the page uses when the sky is blocked:
 *   motion {rms, steps, t}  every 2 s: RMS of linear acceleration (a moving train shakes, a standing one doesn't; the page
 *                    calibrates the moving/stopped threshold against GPS speed) and the walking steps in that window
 *                    (StepCounter, from acceleration peaks; no ACTIVITY_RECOGNITION permission).
 *   cells [...]      every 5 s, only while setCells(true): cell towers the phone hears. The page learns which towers sit
 *                    where on the track while GPS works, then uses them to place the train when it doesn't.
 * Runs while Tracker wants it (page asked for GPS in front, or a trip service is following the trip).
 * All callbacks come on the main thread.
 */
class Sensors implements SensorEventListener {
    interface Sink {
        void motion(double rms, int steps, long t);
        void cells(String json);
    }

    private final Context ctx;
    private final Sink out;
    private final Handler h = new Handler(Looper.getMainLooper());
    private SensorManager sm;
    private boolean linear;
    private final float[] grav = new float[3];
    private final StepCounter steps = new StepCounter();
    private double sumSq = 0;
    private int n = 0;
    private long winStartNs = 0;
    private boolean running = false;
    private boolean cells = false;

    Sensors(Context ctx, Sink out) { this.ctx = ctx; this.out = out; }

    void start() {
        if (running) return;
        running = true;
        sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        Sensor s = sm == null ? null : sm.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        linear = s != null;
        if (s == null && sm != null) s = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        // SENSOR_DELAY_GAME is ~50 Hz: far under the 200 Hz where HIGH_SAMPLING_RATE_SENSORS starts to matter
        if (s != null) sm.registerListener(this, s, SensorManager.SENSOR_DELAY_GAME);
        sumSq = 0; n = 0; winStartNs = 0; steps.reset();
        applyCells();
    }

    void stop() {
        if (!running) return;
        running = false;
        if (sm != null) sm.unregisterListener(this);
        h.removeCallbacks(cellLoop);
    }

    /** cell scan only when someone is looking at the page: it is the costly half and nothing buffers it */
    void setCells(boolean on) { cells = on; applyCells(); }

    private void applyCells() {
        h.removeCallbacks(cellLoop);
        if (running && cells) h.post(cellLoop);
    }

    // ---------- motion ----------
    @Override public void onSensorChanged(SensorEvent e) {
        float x = e.values[0], y = e.values[1], z = e.values[2];
        if (!linear) {   // plain accelerometer: strip gravity with a low-pass filter
            grav[0] = 0.9f * grav[0] + 0.1f * x; grav[1] = 0.9f * grav[1] + 0.1f * y; grav[2] = 0.9f * grav[2] + 0.1f * z;
            x -= grav[0]; y -= grav[1]; z -= grav[2];
        }
        sumSq += (double) x * x + (double) y * y + (double) z * z; n++;
        long ts = e.timestamp;                       // ns on the boot clock: stays right if the phone delivers a late batch after sleeping
        steps.add(ts / 1000000L, x, y, z);
        if (winStartNs == 0) winStartNs = ts;
        if (ts - winStartNs >= 2000000000L && n > 0) {
            double rms = Math.sqrt(sumSq / n);
            sumSq = 0; n = 0; winStartNs = ts;
            int st = steps.closeWindow(ts / 1000000L);
            long ageMs = Math.max(0, (SystemClock.elapsedRealtimeNanos() - ts) / 1000000L);
            out.motion(rms, st, System.currentTimeMillis() - ageMs);
        }
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    // ---------- cell towers ----------
    private final Runnable cellLoop = new Runnable() {
        @Override public void run() {
            if (!running || !cells) return;
            try {
                TelephonyManager tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
                if (Build.VERSION.SDK_INT >= 29) {
                    tm.requestCellInfoUpdate(ctx.getMainExecutor(), new TelephonyManager.CellInfoCallback() {
                        @Override public void onCellInfo(List<CellInfo> l) { pushCells(l); }
                    });
                } else pushCells(tm.getAllCellInfo());
            } catch (SecurityException | NullPointerException ignored) { }
            h.postDelayed(this, 5000);
        }
    };

    private void pushCells(List<CellInfo> list) {
        if (list == null || !running || !cells) return;
        JSONArray a = new JSONArray();
        for (CellInfo c : list) {
            try {
                String id = null; int dbm = 0;
                if (c instanceof CellInfoLte) {
                    CellIdentityLte i = ((CellInfoLte) c).getCellIdentity();
                    dbm = ((CellInfoLte) c).getCellSignalStrength().getDbm();
                    id = i.getCi() != Integer.MAX_VALUE ? "L" + i.getTac() + ":" + i.getCi() : "Lp" + i.getPci() + ":" + i.getEarfcn();
                } else if (Build.VERSION.SDK_INT >= 29 && c instanceof CellInfoNr) {
                    CellIdentityNr i = (CellIdentityNr) ((CellInfoNr) c).getCellIdentity();
                    dbm = ((CellInfoNr) c).getCellSignalStrength().getDbm();
                    id = i.getNci() != Long.MAX_VALUE ? "N" + i.getNci() : "Np" + i.getPci() + ":" + i.getNrarfcn();
                } else if (c instanceof CellInfoGsm) {
                    CellIdentityGsm i = ((CellInfoGsm) c).getCellIdentity();
                    dbm = ((CellInfoGsm) c).getCellSignalStrength().getDbm();
                    if (i.getCid() != Integer.MAX_VALUE) id = "G" + i.getLac() + ":" + i.getCid();
                } else if (c instanceof CellInfoWcdma) {
                    CellIdentityWcdma i = ((CellInfoWcdma) c).getCellIdentity();
                    dbm = ((CellInfoWcdma) c).getCellSignalStrength().getDbm();
                    if (i.getCid() != Integer.MAX_VALUE) id = "W" + i.getLac() + ":" + i.getCid();
                }
                if (id != null) a.put(new JSONObject().put("id", id).put("dbm", dbm).put("reg", c.isRegistered()));
            } catch (Exception ignored) { }
        }
        out.cells(a.toString());
    }
}
