package home.sai.nerul;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.view.Display;
import android.view.WindowManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.Manifest;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

/** Offline WebView shell: the app is the web files bundled in assets/. It never updates itself. */
public class Main extends Activity {
    private WebView web;
    private SharedPreferences prefs;

    // GPS + motion live in Tracker (shared with TripService). Here: the page wants it, and the app is in front
    private boolean gpsWanted = false;
    private Tracker tracker;
    private TripLog tripLog;
    private volatile boolean resumed = false;
    private Compass compass;      // exit guide (web/exit.js): only while the page asks and the app is in front

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("ota", MODE_PRIVATE);
        // trip service safety: it was being started when the app last died -> leave it off in this version, everything else works
        if (prefs.getBoolean("svcTry", false)) prefs.edit().putInt("svcOff", apkCode()).putBoolean("svcTry", false).commit();
        tracker = Tracker.get(this);
        tripLog = new TripLog(this);
        dropOldUpdates();
        web = new WebView(this);
        web.setBackgroundColor(0xff000000);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);          // last tapped train
        ws.setAllowFileAccess(false);           // only the bundled files (android_asset) are ever shown
        web.addJavascriptInterface(new Bridge(), "Native");
        compass = new Compass(this, this::js);
        web.setWebViewClient(new WebViewClient() {     // web links (GitHub, reports) open in the browser, not in the app
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String sc = r.getUrl().getScheme();
                if ("http".equals(sc) || "https".equals(sc)) { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); return true; }
                if (!"file".equals(sc)) { openUri(r.getUrl().toString()); return true; }    // app links (rapido://...) go to that app, never an error page
                return false;
            }
        });
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
        handleWakeCab(getIntent());
    }

    // versions up to 1.16 kept downloaded copies of the app here: gone with the updater
    private void dropOldUpdates() {
        if (!prefs.contains("web") && !prefs.contains("last")) return;
        rmrf(new File(getFilesDir(), "web")); rmrf(new File(getFilesDir(), "web.tmp")); new File(getCacheDir(), "nerul.apk").delete();
        prefs.edit().remove("web").remove("last").remove("auto").remove("offered").apply();
    }

    private int assetWeb() {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(getAssets().open("version.txt")))) {
            return Integer.parseInt(r.readLine().trim());
        } catch (Exception e) { return 0; }
    }

    private int apkCode() {
        try {
            PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
            return p.versionCode;
        } catch (Exception e) { return 0; }
    }

    private String apkName() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    private Feel feel;
    private synchronized Feel feel() { if (feel == null) feel = new Feel(this); return feel; }

    // ---------- JS bridge ----------
    class Bridge {
        @JavascriptInterface public String info() { return infoJson(); }
        @JavascriptInterface public void gps(boolean on) { runOnUiThread(() -> setGps(on)); }
        @JavascriptInterface public boolean openUri(String u) { return Main.this.openUri(u); }   // false: no app takes it
        @JavascriptInterface public boolean ringBt() { return Main.this.ringBt(); }               // false: no Bluetooth audio, stayed silent
        @JavascriptInterface public void fps(boolean high) { runOnUiThread(() -> setFps(high)); }
        @JavascriptInterface public void haptic(String kind) { feel().haptic(kind); }   // tick|detent|tap|select|rapido|warn|arrive
        @JavascriptInterface public void sfx(String kind) { feel().sfx(kind); }          // same kinds, silent per Feel's policy
        @JavascriptInterface public String hapticLevel() { return feel().level(); }      // rich | basic | none
        @JavascriptInterface public void hapticStrong(boolean on) { feel().strong(on); }
        @JavascriptInterface public boolean trip(boolean on) { return Main.this.trip(on); }
        @JavascriptInterface public boolean tripActive() { return TripService.running(); }
        @JavascriptInterface public void tripEnds(String json) { tracker.setTripEnds(json); }   // [[lat,lng],...] memory only, never logged
        @JavascriptInterface public void trainInfo(String num, String url) { Main.this.trainInfo(num, url); }   // -> window.onTrainInfo(num, body)
        @JavascriptInterface public void fixLocation() { runOnUiThread(Main.this::fixLocation); }
        @JavascriptInterface public String drain() { return tracker.drain(); }
        @JavascriptInterface public void gpsRate(int ms) { runOnUiThread(() -> tracker.setGpsRate(ms)); }
        @JavascriptInterface public void log(String line) { tripLog.log(line); }
        // wake-up on the train (Wake.java): json {id, to, at, dep, leadMin, line, cab} arms or refreshes it, "" disarms
        @JavascriptInterface public void wake(String json) { Wake.get(Main.this).set(json); }
        @JavascriptInterface public void wakeStop() { runOnUiThread(() -> Wake.get(Main.this).stop()); }
        @JavascriptInterface public String wakeState() { return Wake.get(Main.this).state(); }
        @JavascriptInterface public void heading(boolean on) { runOnUiThread(() -> compass.set(on)); }   // -> window.onHeading({deg,acc,t,gyro,field,src})
    }

    private String infoJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("apk", apkName()).put("apkCode", apkCode()).put("web", assetWeb());
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    // ---------- wake-up chime, only through Bluetooth audio (earbuds/headphones); silent otherwise ----------
    boolean ringBt() {
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            AudioDeviceInfo bt = null;
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();      // A2DP, BLE headset (26), BLE speaker (27); not the phone-call (SCO) link
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == 26 || t == 27) { if (bt == null || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) bt = d; }
            }
            if (bt == null) return false;
            final int rate = 44100;
            final short[] pcm = chime(rate);
            final AudioTrack tr = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(pcm.length * 2).build();
            tr.write(pcm, 0, pcm.length);
            tr.setPreferredDevice(bt);
            // loud enough to wake you: media volume to at least 70% for the chime, then back to what it was
            final int was = am.getStreamVolume(AudioManager.STREAM_MUSIC), max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            if (was < max * 7 / 10) am.setStreamVolume(AudioManager.STREAM_MUSIC, max * 7 / 10, 0);
            tr.play();
            web.postDelayed(() -> { try { tr.stop(); tr.release(); } catch (Exception e) {} if (was < max * 7 / 10) am.setStreamVolume(AudioManager.STREAM_MUSIC, was, 0); },
                pcm.length * 1000L / rate + 300);
            return true;
        } catch (Exception e) { return false; }
    }

    // ding-dong (A5 then E6, soft attack, ringing decay) four times, ~5 s
    private static short[] chime(int rate) {
        int note = rate * 45 / 100, gap = rate * 3 / 10, one = note * 2 + gap;
        short[] out = new short[one * 4];
        double[] f = {880.0, 1318.5};
        for (int r = 0; r < 4; r++) for (int k = 0; k < 2; k++) for (int i = 0; i < note; i++) {
            double t = i / (double) rate, env = Math.min(1, i / (rate * 0.008)) * Math.exp(-t * 5.5);
            double v = env * (0.75 * Math.sin(2 * Math.PI * f[k] * t) + 0.25 * Math.sin(4 * Math.PI * f[k] * t));
            out[r * one + k * note + i] = (short) (v * 0.8 * Short.MAX_VALUE);
        }
        return out;
    }

    // ---------- refresh rate: the phone's highest while something moves, back to the system's choice when still ----------
    private int hiMode = 0;
    void setFps(boolean high) {
        try {
            if (hiMode == 0) {
                Display d = getWindowManager().getDefaultDisplay();
                Display.Mode cur = d.getMode(), best = cur;
                for (Display.Mode m : d.getSupportedModes())
                    if (m.getPhysicalWidth() == cur.getPhysicalWidth() && m.getPhysicalHeight() == cur.getPhysicalHeight() && m.getRefreshRate() > best.getRefreshRate()) best = m;
                hiMode = best.getModeId();
            }
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            int want = high ? hiMode : 0;
            if (lp.preferredDisplayModeId != want) { lp.preferredDisplayModeId = want; getWindow().setAttributes(lp); }
        } catch (Exception e) { }
    }

    // open another app by its link (Rapido: rapido://navigate?pickLat=..&dropLat=..); false if nothing installed handles it
    boolean openUri(String u) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return true;
        } catch (Exception e) { return false; }
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        handleWakeCab(i);
    }

    // the wake-up notification's "Book Rapido": silence the alarm, remember it's booked, open Rapido (Play Store if it isn't installed)
    private void handleWakeCab(Intent i) {
        if (i == null || !Wake.ACTION_CAB.equals(i.getAction())) return;
        Wake w = Wake.get(this); w.booked(); w.dismiss();
        String u = i.getStringExtra("uri");
        if (u == null || !u.startsWith("rapido://") || !openUri(u)) openUri("https://play.google.com/store/apps/details?id=com.rapido.passenger");
        setIntent(new Intent(this, Main.class));       // a recreated activity must not book again
    }

    // ---------- GPS ----------
    private void setGps(boolean on) {
        gpsWanted = on;
        if (!on) { tracker.setLive(null); return; }
        boolean fine = granted(Manifest.permission.ACCESS_FINE_LOCATION), coarse = granted(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (!fine && !coarse) {        // "approximate" alone is enough to start with; ask once per launch, not on every resume
            if (asked) { js("window.onGps&&onGps({denied:true})"); return; }
            asked = true;
            prefs.edit().putBoolean("locAsked", true).apply();
            boolean notif = needNotif();      // the first time: location, then notifications (the wake-up alarm and the trip use them), one after the other
            if (notif) prefs.edit().putBoolean("notifAsked", true).apply();
            requestPermissions(notif ? new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION, "android.permission.POST_NOTIFICATIONS"}
                : new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 7);
            return;
        }
        if (resumed && needNotif()) {
            prefs.edit().putBoolean("notifAsked", true).apply();
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 8);
        }
        if (!resumed) return;          // hidden: the trip service (if any) keeps buffering, the page gets it from drain()
        tracker.setLive(code -> web.post(() -> web.evaluateJavascript(code, null)));
    }

    // ---------- "Turn on" / "Allow" in the page's location prompt ----------
    private void fixLocation() {
        if (!granted(Manifest.permission.ACCESS_FINE_LOCATION) && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            if (!prefs.getBoolean("locAsked", false) || shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
                prefs.edit().putBoolean("locAsked", true).apply();
                requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 7);
                return;
            }       // Android no longer shows its own question: this app's settings page has the switch
            try { startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) { }
            return;
        }
        try { startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)); } catch (Exception ignored) { }
    }

    // ---------- how late a train is (web/livefeed.js) ----------
    private final java.util.concurrent.ExecutorService feedIo = java.util.concurrent.Executors.newSingleThreadExecutor();
    void trainInfo(String num, String url) {
        if (num == null || url == null || !num.matches("\\d{4,6}") || !url.startsWith("https://")) return;
        try {
            feedIo.execute(() -> {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(5000); c.setReadTimeout(5000); c.setInstanceFollowRedirects(false);
                    if (c.getResponseCode() != 200) return;
                    java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream(); byte[] b = new byte[2048]; int n;
                    try (InputStream in = c.getInputStream()) { while ((n = in.read(b)) > 0 && o.size() < 8192) o.write(b, 0, n); }
                    if (o.size() > 0) js("window.onTrainInfo&&onTrainInfo(" + JSONObject.quote(num) + "," + JSONObject.quote(o.toString("UTF-8")) + ")");
                } catch (Exception ignored) { } finally { if (c != null) c.disconnect(); }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) { }
    }

    // ---------- trip service ----------
    // Page: trip(true) while a trip is under way (call it again now and then: each call renews the 3 h limit), trip(false) when it ends.
    // Returns true if the service is running afterwards. Starting needs the app in front and location allowed; never asks for background location.
    boolean trip(boolean on) {
        try {
            if (!on) { TripService.clearUserStopped(); TripService.stop(); return false; }
            if (TripService.userStopped()) return false;          // he tapped Stop in the notification: respected for 2 hours
            if (TripService.renew()) return true;             // the once-a-minute call: nothing else happens
            if (prefs.getInt("svcOff", 0) == apkCode()) return false;
            if (!resumed) return false;                           // Android only lets a foreground service with location start from the front
            if (!granted(Manifest.permission.ACCESS_FINE_LOCATION) && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return false;
            if (TripService.startInFlight()) return true;         // asked a moment ago, service not up yet: no second start, no second notification
            try {
                prefs.edit().putBoolean("svcTry", true).commit();
                startForegroundService(new Intent(this, TripService.class).setAction(TripService.ACTION_START));
            } catch (IllegalStateException | SecurityException e) {   // ForegroundServiceStartNotAllowedException is an IllegalStateException
                prefs.edit().putBoolean("svcTry", false).commit();
                return false;
            }
            if (needNotif()) {
                prefs.edit().putBoolean("notifAsked", true).apply();   // once, ever; the trip works without the notification being visible
                runOnUiThread(() -> { try { requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 8); } catch (Exception ignored) { } });
            }
            return true;
        } catch (Exception e) { return false; }
    }

    private boolean needNotif() { return Build.VERSION.SDK_INT >= 33 && !granted("android.permission.POST_NOTIFICATIONS") && !prefs.getBoolean("notifAsked", false); }
    private boolean asked = false;
    private boolean granted(String perm) { return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED; }
    private void js(String code) { web.post(() -> web.evaluateJavascript(code, null)); }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code != 7) return;
        boolean ok = granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (ok) { if (gpsWanted) setGps(true); }      // the dialog pauses the page; if it isn't asking right now it asks again when back
        else web.evaluateJavascript("window.onGps&&onGps({denied:true})", null);
    }

    private static void rmrf(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) rmrf(k);
        f.delete();
    }

    // ---------- lifecycle ----------
    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        web.onResume();
        Wake.get(this).stop();         // opening the app is "I'm awake"
        compass.resume();
        web.evaluateJavascript("typeof catchUp==='function'&&(PENDING=true);typeof refresh==='function'&&refresh()", null);      // also after a dialog on top, when the page never noticed it was covered
        if (gpsWanted) setGps(true);
    }

    @Override
    protected void onPause() {
        resumed = false;
        compass.pause();            // compass sensors never run in the background
        tracker.setLive(null);      // stops GPS + sensors, unless a trip service is following the trip
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        synchronized (this) { if (feel != null) feel.release(); feel = null; }
        feedIo.shutdownNow();
        tracker.setLive(null);      // the Tracker outlives this activity: let go of the page
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();   // closes sheets, then back to the station picker
        else super.onBackPressed();
    }
}
