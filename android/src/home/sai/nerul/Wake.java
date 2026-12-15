package home.sai.nerul;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRouting;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;

/**
 * The wake-up on the train, run natively so it works with the screen off and the page frozen.
 *
 * The page arms it (Native.wake(json)) when a ride starts and re-sends it as the delay changes; Native.wake("") disarms.
 * WakeLogic decides; this class feeds it every location fix (Tracker, front or hidden) and a 5 s clock tick, and rings:
 * headphones only (Bluetooth A2DP, LE audio headset, wired, USB; never the phone speaker), a strong vibration, and a
 * high-importance notification with "Stop alarm" (and "Book Rapido" into Nerul).
 *
 * Screen off: while armed a PARTIAL_WAKE_LOCK (with a timeout a few minutes past the expected arrival, at most 3 h)
 * keeps the CPU running, so the main-looper tick and the GPS callbacks keep coming. The trip service (foreground,
 * type location) keeps the process at foreground priority, so it is not killed or frozen as a cached app, and a phone
 * moving on a train does not enter deep Doze (it needs the device stationary), which is when wake locks are ignored.
 * Without the trip service (refused, or he tapped Stop) the lock and tick still run while the process lives; Android
 * may then kill the process, which is the one case this cannot cover.
 *
 * State: the plan and the ids that already rang live in SharedPreferences "wake", so a recreated activity or a new
 * process re-arms the same ride without ringing twice. Coordinates are never logged.
 */
final class Wake {
    static final String ACTION_AWAKE = "home.sai.nerul.WAKE_AWAKE", ACTION_GONE = "home.sai.nerul.WAKE_GONE", ACTION_CAB = "home.sai.nerul.WAKE_CAB";
    static final long TICK_MS = 5000, RING_MS = 60_000, MAX_LOCK_MS = 3 * 3600_000L;
    private static final int NOTE_ID = 42;
    private static final String CHANNEL = "wake";

    private static Wake inst;
    static synchronized Wake get(Context c) {
        if (inst == null) inst = new Wake(c.getApplicationContext());
        return inst;
    }

    private final Context ctx;
    private final SharedPreferences prefs;
    private final Handler h = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock lock;
    private WakeLogic plan;
    private String to = "", cab = "";
    private static volatile boolean ringing;
    static boolean isRinging() { return ringing; }      // Feel keeps quiet: a button buzz would replace the alarm's vibration on older phones

    private Wake(Context c) {
        ctx = c;
        prefs = c.getSharedPreferences("wake", Context.MODE_PRIVATE);
        restoreVolume();                    // a ring cut short by a crash or kill: give the media volume back
        String saved = prefs.getString("plan", "");
        if (!saved.isEmpty()) h.post(() -> arm(saved, false));
    }

    // ---------- arming (any thread in, main thread inside) ----------
    void set(String json) { h.post(() -> arm(json == null ? "" : json, true)); }

    private void arm(String json, boolean save) {
        if (json.isEmpty()) { disarm(); return; }
        try {
            JSONObject o = new JSONObject(json);
            String id = o.getString("id");
            long at = o.getLong("at"), dep = o.optLong("dep", 0), now = System.currentTimeMillis();
            if (now > at + WakeLogic.GRACE_MS + 10 * 60_000L) { disarm(); return; }          // a stale plan from long ago
            JSONArray a = o.optJSONArray("line");
            double[][] line = new double[a == null ? 0 : a.length()][];
            for (int i = 0; i < line.length; i++) { JSONArray p = a.getJSONArray(i); line[i] = new double[]{p.getDouble(0), p.getDouble(1), p.getDouble(2)}; }
            plan = WakeLogic.arm(plan, id, dep, at, o.optDouble("leadMin", 2), line, rang(), now);
            to = o.optString("to", ""); cab = o.optString("cab", "");
            if (save) prefs.edit().putString("plan", json).apply();
            if (plan.done) { if (!ringing) release(); return; }
            hold(at);
            h.removeCallbacks(tick); h.post(tick);
        } catch (Exception e) { disarm(); }
    }

    private void disarm() {
        plan = null; h.removeCallbacks(tick);
        prefs.edit().remove("plan").apply();
        if (!ringing) release();
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            WakeLogic p = plan;
            if (p == null) return;
            if (p.step(System.currentTimeMillis())) { fire(); return; }
            if (p.done) { if (!ringing) release(); return; }
            h.postDelayed(this, TICK_MS);
        }
    };

    /** every location fix, front or hidden (Tracker, main thread) */
    void fix(double lat, double lng, double acc, long t) {
        WakeLogic p = plan;
        if (p == null || p.done) return;
        if (p.fix(lat, lng, acc, t, System.currentTimeMillis())) fire();
        else if (p.done && !ringing) release();
    }

    private void hold(long at) {
        long ms = Math.max(60_000L, Math.min(MAX_LOCK_MS, at + WakeLogic.GRACE_MS + 5 * 60_000L - System.currentTimeMillis()));
        try {
            if (lock == null) {
                lock = ((PowerManager) ctx.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "onboard:wake");
                lock.setReferenceCounted(false);
            }
            lock.acquire(ms);                // re-acquiring a non-counted lock just moves its timeout
        } catch (Exception ignored) { }
    }

    private void release() { try { if (lock != null && lock.isHeld()) lock.release(); } catch (Exception ignored) { } }

    private Set<String> rang() {
        Set<String> s = new HashSet<>();
        try {
            JSONObject r = new JSONObject(prefs.getString("rang", "{}"));
            for (Iterator<String> it = r.keys(); it.hasNext(); ) s.add(it.next());
        } catch (Exception ignored) { }
        return s;
    }

    private void markRang(String id) {
        try {
            JSONObject r = new JSONObject(prefs.getString("rang", "{}")), keep = new JSONObject();
            long now = System.currentTimeMillis();
            for (Iterator<String> it = r.keys(); it.hasNext(); ) { String k = it.next(); if (now - r.getLong(k) < 24 * 3600_000L) keep.put(k, r.getLong(k)); }
            keep.put(id, now);
            prefs.edit().putString("rang", keep.toString()).commit();       // before ringing: a crash mid-ring must not ring it again
        } catch (Exception ignored) { }
    }

    /** {armed, id, to, due (ms, by the clock), rang, ringing, booked} for the page */
    String state() {
        try {
            WakeLogic p = plan;
            JSONObject o = new JSONObject().put("armed", p != null && !p.done).put("ringing", ringing).put("booked", prefs.getString("booked", ""));
            if (p != null) o.put("id", p.id).put("to", to).put("due", p.dueAt()).put("rang", p.fired || rang().contains(p.id)).put("why", p.why);
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    void booked() { WakeLogic p = plan; prefs.edit().putString("booked", p != null ? p.id : "?").apply(); }

    // ---------- the alarm ----------
    private void fire() {
        WakeLogic p = plan;
        if (p == null) return;
        markRang(p.id);
        hold(System.currentTimeMillis() + RING_MS);
        long left = Math.max(1, Math.round((p.estAt - System.currentTimeMillis()) / 60_000.0));
        String title = (to.isEmpty() ? "Your stop" : to) + " in " + left + " min";
        ringing = true;
        try { notifyNow(title); } catch (Exception ignored) { }
        try { vibrate(); } catch (Exception ignored) { }
        try { sound(); } catch (Exception ignored) { stopSound(); }
        h.removeCallbacks(stopper); h.postDelayed(stopper, RING_MS);
    }

    /** "Stop alarm", a touch in the app, opening it: silence and stillness now, media volume back */
    private final Runnable stopper = this::stop;
    void stop() {
        h.removeCallbacks(stopper);
        stopSound();
        try { ((Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE)).cancel(); } catch (Exception ignored) { }
        boolean was = ringing; ringing = false;
        if (was && (plan == null || plan.done)) release();
    }

    void dismiss() { stop(); try { ((NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE)).cancel(NOTE_ID); } catch (Exception ignored) { } }

    private void vibrate() {
        Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
        if (v == null || !v.hasVibrator()) return;
        // three long hard buzzes, a pause, again: repeats until stop()
        long[] t = {0, 900, 300, 900, 300, 1400, 1200};
        int[] amp = {0, 255, 0, 255, 0, 255, 0};
        AudioAttributes aa = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build();
        v.vibrate(v.hasAmplitudeControl() ? VibrationEffect.createWaveform(t, amp, 0) : VibrationEffect.createWaveform(t, 0), aa);
    }

    // headphone outputs only: the phone speaker (and a Bluetooth/LE speaker, or the call link) never rings
    static boolean headphone(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == 26 /* TYPE_BLE_HEADSET, API 31 */;
    }

    private AudioTrack track;
    private AudioFocusRequest focus;
    private final Runnable ramp = new Runnable() { @Override public void run() { rampStep(); } };
    private long ringStart;
    private int volMax, volTop;

    private void sound() {
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        AudioDeviceInfo dev = null;
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS))
            if (headphone(d.getType()) && (dev == null || d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)) dev = d;
        if (dev == null) return;                                // no headphones: vibration and the notification only
        AudioAttributes attrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        // media, not alarm: the alarm stream is forced to the speaker on most phones; media follows the headphones
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attrs)
            .setOnAudioFocusChangeListener(ch -> { if (ch == AudioManager.AUDIOFOCUS_LOSS) stopSound(); }, h).build();
        if (am.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { focus = null; return; }   // a call is on: don't talk over it
        final int rate = 44100;
        short[] pcm = chime(rate);
        track = new AudioTrack.Builder().setAudioAttributes(attrs)
            .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(pcm.length * 2).build();
        track.write(pcm, 0, pcm.length);
        track.setLoopPoints(0, pcm.length, -1);
        track.setPreferredDevice(dev);
        track.addOnRoutingChangedListener((AudioRouting r) -> { AudioDeviceInfo d = r.getRoutedDevice(); if (d != null && !headphone(d.getType())) stopSound(); }, h);
        volMax = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        int was = am.getStreamVolume(AudioManager.STREAM_MUSIC);
        prefs.edit().putInt("volWas", was).commit();            // given back in stopSound, or on the next start after a crash
        volTop = Math.max(was, volMax * 85 / 100);
        am.setStreamVolume(AudioManager.STREAM_MUSIC, Math.max(was, volMax * 35 / 100), 0);
        track.setVolume(0.15f);
        ringStart = System.currentTimeMillis();
        track.play();
        h.postDelayed(() -> {                                   // the route it really took: not headphones, silence at once
            AudioTrack t = track; if (t == null) return;
            AudioDeviceInfo d = t.getRoutedDevice();
            if (d != null && !headphone(d.getType())) stopSound();      // unknown yet = sleeping earbuds waking up; the routing listener above stays on guard
        }, 250);
        h.postDelayed(ramp, 1000);
    }

    // gentle for the first seconds, then louder: track gain 0.15 -> 1 over 10 s, then media volume up to 85 % by 20 s
    private void rampStep() {
        AudioTrack t = track; if (t == null) return;
        double s = (System.currentTimeMillis() - ringStart) / 1000.0;
        try {
            t.setVolume((float) Math.min(1, 0.15 + 0.085 * s));
            if (s > 10) {
                AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                int cur = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                if (cur < volTop) am.setStreamVolume(AudioManager.STREAM_MUSIC, Math.min(volTop, cur + Math.max(1, volMax / 10)), 0);
            }
        } catch (Exception ignored) { }
        h.postDelayed(ramp, 1000);
    }

    private void stopSound() {
        h.removeCallbacks(ramp);
        AudioTrack t = track; track = null;
        if (t != null) { try { t.stop(); } catch (Exception ignored) { } try { t.release(); } catch (Exception ignored) { } }
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (focus != null) { try { am.abandonAudioFocusRequest(focus); } catch (Exception ignored) { } focus = null; }
        restoreVolume();
    }

    private void restoreVolume() {
        int was = prefs.getInt("volWas", -1);
        if (was < 0) return;
        try { ((AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE)).setStreamVolume(AudioManager.STREAM_MUSIC, was, 0); } catch (Exception ignored) { }
        prefs.edit().remove("volWas").apply();
    }

    // ding-dong-ding (A5, E6, A6), soft attack, ringing decay, then a breath: ~2.4 s, looped
    private static short[] chime(int rate) {
        int note = rate * 45 / 100, one = rate * 24 / 10;
        short[] out = new short[one];
        double[] f = {880.0, 1318.5, 1760.0};
        for (int k = 0; k < 3; k++) for (int i = 0; i < note + rate / 5 && k * note + i < one; i++) {
            double t = i / (double) rate, env = Math.min(1, i / (rate * 0.008)) * Math.exp(-t * 5.0);
            double v = env * (0.75 * Math.sin(2 * Math.PI * f[k] * t) + 0.25 * Math.sin(4 * Math.PI * f[k] * t));
            int j = k * note + i; out[j] = (short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, out[j] + v * 0.7 * Short.MAX_VALUE));
        }
        return out;
    }

    // ---------- the notification ----------
    private void notifyNow(String title) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Wake-up on the train", NotificationManager.IMPORTANCE_HIGH);
            c.setSound(null, null);          // the sound is ours, through headphones only; the channel's would use the speaker
            c.enableVibration(false);        // ours is stronger and stops with "Stop alarm"
            nm.createNotificationChannel(c);
        }
        int imm = PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(ctx, 10, new Intent(ctx, Main.class), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        PendingIntent awake = PendingIntent.getBroadcast(ctx, 11, new Intent(ctx, Act.class).setAction(ACTION_AWAKE), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        PendingIntent gone = PendingIntent.getBroadcast(ctx, 12, new Intent(ctx, Act.class).setAction(ACTION_GONE), PendingIntent.FLAG_UPDATE_CURRENT | imm);
        Notification.Builder b = new Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText("Wake up now. Rings for 1 minute, once.")
            .setCategory(Notification.CATEGORY_ALARM).setAutoCancel(true).setContentIntent(open).setDeleteIntent(gone)
            .setTimeoutAfter(30 * 60_000L)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat), "Stop alarm", awake).build());
        if (!cab.isEmpty()) {
            // an activity, not a broadcast: Android 12+ won't let a receiver start Rapido from a notification
            PendingIntent book = PendingIntent.getActivity(ctx, 13, new Intent(ctx, Main.class).setAction(ACTION_CAB).putExtra("uri", cab), PendingIntent.FLAG_UPDATE_CURRENT | imm);
            b.addAction(new Notification.Action.Builder(Icon.createWithResource(ctx, R.drawable.ic_stat), "Book Rapido", book).build());
        }
        nm.notify(NOTE_ID, b.build());
    }

    /** the notification's "Stop alarm" and swipe-away */
    public static class Act extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            Wake w = get(c);
            if (ACTION_AWAKE.equals(i.getAction())) w.dismiss(); else w.stop();
        }
    }
}
