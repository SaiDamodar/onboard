package home.sai.nerul;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.SoundPool;
import android.os.Build;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;

import java.io.File;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Tactile + audible interface feedback for the JS bridge (Native.haptic / Native.sfx).
 * Every public method is cheap, never blocks, never throws, and is safe to call from the
 * WebView's JavaBridge thread. Effects are built once up front; sounds are rendered to WAVs
 * in the cache dir on a background thread and played through one SoundPool.
 *
 * Sound policy (sfx is silent when any of these hold):
 *  - ringer is silent or vibrate (the phone is meant to be quiet),
 *  - music/media is playing (a tick on top of a song is noise),
 *  - a call or ringing is active (audio mode != NORMAL),
 *  - headphones are the output (wired, USB, Bluetooth A2DP/SCO/LE): a click straight into the
 *    ear canal is far more intrusive than through the phone speaker. Haptics still fire.
 */
final class Feel {
    private static final String[] KINDS = {"tick1", "tick", "tick3", "detent", "tap", "up", "select", "rapido", "warn", "arrive"};
    private static final int SR = 44100;

    private final Context ctx;
    private final Vibrator vib;
    private final Map<String, VibrationEffect> fx = new HashMap<>(), hard = new HashMap<>();   // normal and strong; built in the constructor, read-only after
    private volatile boolean strong = true;
    void strong(boolean on) { strong = on; }
    private final String level;
    private final Object attrs;   // VibrationAttributes (33+), AudioAttributes (older) or null

    private final AudioManager am;
    private volatile SoundPool pool;
    private final Map<String, Integer> sound = new ConcurrentHashMap<>();   // kind -> sampleId, only once loaded
    private final Map<Integer, String> pending = new ConcurrentHashMap<>();
    private final Random rnd = new Random();
    private volatile boolean released;
    private volatile long gateAt, lastSfx;
    private volatile boolean gateOk;

    Feel(Context c) {
        ctx = c.getApplicationContext();
        Vibrator v = null;
        try { v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE); } catch (Throwable t) {}
        if (v != null && !v.hasVibrator()) v = null;
        vib = v;
        Object a = null;
        try {
            if (Build.VERSION.SDK_INT >= 33) a = VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH);
            else a = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        } catch (Throwable t) {}
        attrs = a;
        String lv = "none";
        if (vib != null) {
            int rich = 0;
            for (String k : KINDS) {
                try {
                    VibrationEffect e = Build.VERSION.SDK_INT >= 30 ? composition(k) : null;
                    if (e != null) rich++; else e = fallback(k);
                    if (e != null) fx.put(k, e);
                } catch (Throwable t) {}
                try { hard.put(k, strongest(k)); } catch (Throwable t) {}
            }
            lv = fx.isEmpty() ? "none" : rich == KINDS.length ? "rich" : "basic";
        }
        level = lv;
        AudioManager m = null;
        try { m = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE); } catch (Throwable t) {}
        am = m;
        final Thread t = new Thread(this::initSound, "feel-sfx");
        t.setDaemon(true);
        t.start();
    }

    // ---------- haptics ----------

    // Strong: the motor driven at full amplitude for long enough to swing all the way, then cut dead. Crisp and hard, no buzz tail.
    private VibrationEffect strongest(String k) {
        long[] t; int[] a;
        switch (k) {
            case "tick1":  t = new long[]{0, 9};                  a = new int[]{0, 200}; break;
            case "tick":   t = new long[]{0, 13};                 a = new int[]{0, 255}; break;                  // pawl into the tooth
            case "tick3":  t = new long[]{0, 18};                 a = new int[]{0, 255}; break;
            case "detent": t = new long[]{0, 34};                 a = new int[]{0, 255}; break;                  // last tooth
            case "tap":    t = new long[]{0, 17};                 a = new int[]{0, 255}; break;                  // key bottoms out
            case "up":     t = new long[]{0, 8};                  a = new int[]{0, 190}; break;                  // key comes back
            case "select": t = new long[]{0, 12, 14, 48};         a = new int[]{0, 220, 0, 255}; break;          // click, bolt home
            case "rapido": t = new long[]{0, 24, 60, 55};         a = new int[]{0, 255, 0, 255}; break;
            case "warn":   t = new long[]{0, 45, 75, 45};         a = new int[]{0, 255, 0, 255}; break;
            default:       t = new long[]{0, 14, 40, 30};         a = new int[]{0, 200, 0, 255}; break;
        }
        return vib.hasAmplitudeControl() ? VibrationEffect.createWaveform(t, a, -1) : VibrationEffect.createWaveform(t, -1);
    }

    private static int[] prims(String k) {
        // CLICK 1, THUD 3, TICK 7: ids written out so older class loaders never resolve them
        switch (k) {
            case "up":     return new int[]{7};
            case "tick1": case "tick": case "tap": return new int[]{1};
            case "tick3":  return new int[]{1};
            case "detent": return new int[]{1, 3};
            default:       return new int[]{1, 3};
        }
    }

    private VibrationEffect composition(String k) {
        int[] p = prims(k);
        if (!vib.areAllPrimitivesSupported(p)) return null;
        VibrationEffect.Composition c = VibrationEffect.startComposition();
        switch (k) {
            case "up":     c.addPrimitive(p[0], 0.6f); break;
            case "tick1":  c.addPrimitive(p[0], 0.4f); break;
            case "tick":   c.addPrimitive(p[0], 0.6f); break;
            case "tap":    c.addPrimitive(p[0], 0.8f); break;
            case "tick3":  c.addPrimitive(p[0], 0.9f); break;
            case "rapido": c.addPrimitive(p[0], 1f); c.addPrimitive(p[1], 1f, 60); break;
            case "warn":   c.addPrimitive(p[1], 0.8f); c.addPrimitive(p[1], 0.8f, 90); break;
            case "arrive": c.addPrimitive(p[0], 0.6f); c.addPrimitive(p[1], 0.7f, 45); break;
            default:       c.addPrimitive(p[0], 1f); c.addPrimitive(p[1], 1f, 10); break;        // detent, select
        }
        return c.compose();
    }

    private VibrationEffect fallback(String k) {
        if (Build.VERSION.SDK_INT >= 29) {
            switch (k) {
                case "up": case "tick1": return VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK);
                case "tick": case "tap": case "tick3": return VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK);
                case "detent": case "select": return VibrationEffect.createPredefined(VibrationEffect.EFFECT_HEAVY_CLICK);
                default: return VibrationEffect.createPredefined(VibrationEffect.EFFECT_DOUBLE_CLICK);
            }
        }
        return strongest(k);
    }

    String level() { return level; }

    // vibrate() is a call into the system: on its own thread, so the page never waits for it
    private final java.util.concurrent.ThreadPoolExecutor io = new java.util.concurrent.ThreadPoolExecutor(1, 1, 0, java.util.concurrent.TimeUnit.SECONDS,
        new java.util.concurrent.ArrayBlockingQueue<Runnable>(3), x -> { Thread t = new Thread(x, "feel"); t.setDaemon(true); t.setPriority(Thread.MAX_PRIORITY); return t; },
        new java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy());

    void haptic(String kind) {
        try {
            if (released || vib == null || kind == null) return;
            VibrationEffect x = strong ? hard.get(kind) : fx.get(kind); final VibrationEffect e = x != null ? x : fx.get(kind);
            if (e != null) io.execute(() -> vibrate(e));
        } catch (Throwable t) {}
    }
    private void vibrate(VibrationEffect e) {
        try {
            if (released || Wake.isRinging()) return;
            if (Build.VERSION.SDK_INT >= 33 && attrs instanceof VibrationAttributes) vib.vibrate(e, (VibrationAttributes) attrs);
            else if (attrs instanceof AudioAttributes) vib.vibrate(e, (AudioAttributes) attrs);
            else vib.vibrate(e);
        } catch (Throwable t) {}
    }

    // ---------- sound ----------

    private void initSound() {
        try {
            File dir = new File(ctx.getCacheDir(), "feel");
            dir.mkdirs();
            SoundPool sp = new SoundPool.Builder().setMaxStreams(6).setAudioAttributes(
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build();
            sp.setOnLoadCompleteListener((p, id, status) -> {
                String k = pending.remove(id);
                if (k != null && status == 0) sound.put(k, id);
            });
            if (released) { sp.release(); return; }
            pool = sp;
            for (String k : Clicks.KINDS) {
                File f = new File(dir, "knock_" + k + ".wav");
                writeWav(f, Clicks.render(k));
                if (released) return;
                pending.put(sp.load(f.getAbsolutePath(), 1), k);
            }
        } catch (Throwable t) {}
    }

    void sfx(String kind) {
        try {
            SoundPool sp = pool;
            if (released || sp == null || kind == null || Wake.isRinging()) return;
            long now = System.nanoTime() / 1000000L;
            if (now - lastSfx < 14) return;
            Integer id = sound.get(kind);
            if (id == null || !allowed(now)) return;
            lastSfx = now;
            float vol = kind.equals("tick") ? 0.75f : kind.equals("up") ? 0.6f : kind.equals("tap") ? 0.8f : 1f;
            sp.play(id, vol, vol, 1, 0, 0.99f + rnd.nextFloat() * 0.02f);      // one tool, one sound: no change of pitch to hear
        } catch (Throwable t) {}
    }

    /** Gate re-evaluated at most every 1.5 s; the AudioManager calls are binder hops. */
    private boolean allowed(long now) {
        if (now - gateAt < 1500) return gateOk;
        boolean ok = false;
        try {
            if (am != null && am.getRingerMode() == AudioManager.RINGER_MODE_NORMAL
                    && am.getMode() == AudioManager.MODE_NORMAL && !am.isMusicActive()) {
                ok = true;
                for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_WIRED_HEADSET
                            || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                            || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                            || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET))) { ok = false; break; }
                }
            }
        } catch (Throwable t) {}
        gateOk = ok;
        gateAt = now;
        return ok;
    }

    void release() {
        released = true;
        try { io.shutdownNow(); } catch (Throwable t) {}
        try { SoundPool sp = pool; pool = null; if (sp != null) sp.release(); } catch (Throwable t) {}
        sound.clear();
        pending.clear();
        try { if (vib != null) { if (!Wake.isRinging()) vib.cancel(); }; } catch (Throwable t) {}
    }

    private static void writeWav(File f, short[] pcm) throws java.io.IOException {
        int dl = pcm.length * 2;
        byte[] o = new byte[44 + dl];
        put(o, 0, "RIFF"); le32(o, 4, 36 + dl); put(o, 8, "WAVEfmt "); le32(o, 16, 16);
        o[20] = 1; o[22] = 1; le32(o, 24, SR); le32(o, 28, SR * 2); o[32] = 2; o[34] = 16;
        put(o, 36, "data"); le32(o, 40, dl);
        for (int i = 0; i < pcm.length; i++) { o[44 + 2 * i] = (byte) pcm[i]; o[45 + 2 * i] = (byte) (pcm[i] >> 8); }
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream w = new FileOutputStream(tmp)) { w.write(o); }
        if (!tmp.renameTo(f)) throw new java.io.IOException("rename");
    }
    private static void put(byte[] o, int at, String s) { for (int i = 0; i < s.length(); i++) o[at + i] = (byte) s.charAt(i); }
    private static void le32(byte[] o, int at, int v) { for (int i = 0; i < 4; i++) o[at + i] = (byte) (v >> (8 * i)); }
}
