package home.sai.nerul;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.GeomagneticField;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.SystemClock;
import android.view.Surface;

import java.util.Locale;

/**
 * Compass for the exit guide (web/exit.js). Only runs while the page asked (Native.heading(true)) AND the activity is in
 * front; Main calls pause()/resume() so the sensors are always let go of in the background.
 *
 * Emits window.onHeading({deg, acc, t, gyro, field, src}) at most ~15 Hz:
 *   deg   true-north degrees clockwise of where the phone "faces": the top edge when it lies flat, the back camera when it is
 *         held upright, smoothly in between (horizontal part of top + back). Screen rotation is applied; magnetic
 *         declination is added (GeomagneticField at the last known fix, Mumbai if none).
 *   acc   estimated heading error in degrees: TYPE_ROTATION_VECTOR's own estimate when the phone gives one, else from the
 *         magnetometer's accuracy status (high 15, medium 30, low 60, unreliable 180).
 *   t     ms epoch.
 *   gyro  the same facing direction from TYPE_GAME_ROTATION_VECTOR (gyroscope + accelerometer, no magnetometer): arbitrary
 *         zero, but it does not get pulled by steel and motors. The page compares how deg and gyro change to spot a compass
 *         that is drifting while the person is not turning. null when the phone has no such sensor.
 *   field measured magnetic field strength / the Earth's field expected here (GeomagneticField). Steel and motors push it
 *         far from 1; null before the first magnetometer reading.
 *   src   "rv" rotation vector, "am" accelerometer + magnetometer fallback.
 * All callbacks on the main thread.
 */
class Compass implements SensorEventListener {
    private final Activity act;
    private final Sink out;
    interface Sink { void js(String code); }

    private SensorManager sm;
    private boolean wanted = false, front = true, running = false, fallback = false;
    private final float[] R = new float[9], grav = new float[3], mag = new float[3];
    private boolean haveGrav = false, haveMag = false;
    private float rvAcc = -1;          // radians, from the rotation vector (values[4]); -1 unknown
    private int magStatus = SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM;
    private double gyroDeg = Double.NaN;
    private float decl = 0, fieldUT = 45;    // expected Earth field strength here, microtesla
    private double fieldRatio = Double.NaN;    // measured / expected, smoothed
    private long lastEmit = 0;

    Compass(Activity act, Sink out) { this.act = act; this.out = out; }

    void set(boolean on) { wanted = on; apply(); }
    void pause() { front = false; apply(); }
    void resume() { front = true; apply(); }

    private void apply() {
        boolean want = wanted && front;
        if (want == running) return;
        running = want;
        if (sm == null) sm = (SensorManager) act.getSystemService(Context.SENSOR_SERVICE);
        if (sm == null) return;
        if (!want) { sm.unregisterListener(this); return; }
        decl = declination();
        haveGrav = haveMag = false; gyroDeg = Double.NaN; fieldRatio = Double.NaN; rvAcc = -1; lastEmit = 0;
        Sensor rv = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        Sensor game = sm.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR);
        Sensor m = sm.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD);
        fallback = rv == null;
        if (rv != null) sm.registerListener(this, rv, SensorManager.SENSOR_DELAY_GAME);
        else {
            Sensor a = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            if (a != null) sm.registerListener(this, a, SensorManager.SENSOR_DELAY_GAME);
        }
        if (m != null) sm.registerListener(this, m, SensorManager.SENSOR_DELAY_GAME);     // fallback data, and its accuracy status
        if (game != null) sm.registerListener(this, game, SensorManager.SENSOR_DELAY_GAME);
    }

    private float declination() {
        double lat = 19.1, lng = 73.0;
        try {
            if (act.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    || act.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                LocationManager lm = (LocationManager) act.getSystemService(Context.LOCATION_SERVICE);
                Location l = lm == null ? null : lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER);
                if (l != null) { lat = l.getLatitude(); lng = l.getLongitude(); }
            }
        } catch (Exception ignored) { }
        GeomagneticField g = new GeomagneticField((float) lat, (float) lng, 0, System.currentTimeMillis());
        fieldUT = g.getFieldStrength() / 1000f;
        return g.getDeclination();
    }

    /** facing direction from a rotation matrix (device -> world East/North/Up), screen rotation applied; NaN if undefined */
    private double facing(float[] r) {
        int rot = Surface.ROTATION_0;
        try { rot = act.getWindowManager().getDefaultDisplay().getRotation(); } catch (Exception ignored) { }
        // device axes in world coords: column k of R = (r[k], r[3+k], r[6+k])
        int upAx = 1; float upSign = 1;                    // which device axis is "up" on the screen
        if (rot == Surface.ROTATION_90) { upAx = 0; upSign = -1; }
        else if (rot == Surface.ROTATION_180) { upAx = 1; upSign = -1; }
        else if (rot == Surface.ROTATION_270) { upAx = 0; upSign = 1; }
        double e = upSign * r[upAx] - r[2], n = upSign * r[3 + upAx] - r[5];   // top + back (-Z), horizontal part
        if (Math.hypot(e, n) < 0.15) return Double.NaN;
        return (Math.toDegrees(Math.atan2(e, n)) + 360) % 360;
    }

    @Override public void onSensorChanged(SensorEvent ev) {
        if (!running) return;
        int type = ev.sensor.getType();
        if (type == Sensor.TYPE_GAME_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(R, ev.values);
            double f = facing(R); if (!Double.isNaN(f)) gyroDeg = f;
            return;
        }
        if (type == Sensor.TYPE_MAGNETIC_FIELD) {
            System.arraycopy(ev.values, 0, mag, 0, 3); haveMag = true;
            double r = Math.sqrt(mag[0] * mag[0] + mag[1] * mag[1] + mag[2] * mag[2]) / fieldUT;
            fieldRatio = Double.isNaN(fieldRatio) ? r : 0.8 * fieldRatio + 0.2 * r;
            if (!fallback) return;
        } else if (type == Sensor.TYPE_ACCELEROMETER) {
            for (int i = 0; i < 3; i++) grav[i] = haveGrav ? 0.8f * grav[i] + 0.2f * ev.values[i] : ev.values[i];
            haveGrav = true;
            return;          // emit on the magnetometer tick
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastEmit < 66) return;                  // ~15 Hz at most
        double deg;
        if (type == Sensor.TYPE_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(R, ev.values);
            if (ev.values.length > 4) rvAcc = ev.values[4];
        } else {
            if (!haveGrav || !haveMag || !SensorManager.getRotationMatrix(R, null, grav, mag)) return;
        }
        deg = facing(R);
        if (Double.isNaN(deg)) return;
        lastEmit = now;
        deg = ((deg + decl) % 360 + 360) % 360;
        double acc = rvAcc > 0 ? Math.toDegrees(rvAcc) : statusDeg();
        if (!fallback && rvAcc > 0) acc = Math.max(acc, statusDeg() >= 60 ? statusDeg() : 0);   // a low-status magnetometer overrides an optimistic estimate
        String js = String.format(Locale.US, "window.onHeading&&onHeading({deg:%.1f,acc:%.0f,t:%d,gyro:%s,field:%s,src:\"%s\"})",
                deg, acc, System.currentTimeMillis(), Double.isNaN(gyroDeg) ? "null" : String.format(Locale.US, "%.1f", gyroDeg),
                Double.isNaN(fieldRatio) ? "null" : String.format(Locale.US, "%.2f", fieldRatio), fallback ? "am" : "rv");
        out.js(js);
    }

    private double statusDeg() {
        switch (magStatus) {
            case SensorManager.SENSOR_STATUS_ACCURACY_HIGH: return 15;
            case SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM: return 30;
            case SensorManager.SENSOR_STATUS_ACCURACY_LOW: return 60;
            default: return 180;
        }
    }

    @Override public void onAccuracyChanged(Sensor s, int a) {
        if (s.getType() == Sensor.TYPE_MAGNETIC_FIELD) magStatus = a;
    }
}
