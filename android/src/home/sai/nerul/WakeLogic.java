package home.sai.nerul;

/**
 * When to wake him on the train: plain Java (no Android), so android/test/WakeLogicTest.java runs it on a computer.
 * Wake.java feeds it the page's plan, every location fix and a clock tick, and rings when step() says so.
 *
 * Plan (from the page, Native.wake): id, dep = departure (ms), at = expected arrival (ms, delay included), lead (min),
 * line = [lat, lng, scheduled minutes before arrival] along the track.
 *
 * Expected arrival (estAt) starts as the page's `at`. A good fix (accuracy <= GOOD_ACC, on the line) replaces it with
 * fix time + scheduled minutes left from that point, so a late train (fix behind the timetable, or standing at a
 * station) pushes it back. Fire when estAt - now <= lead. With no fresh fix the same estimate fires EARLY_MIN sooner:
 * a dead GPS errs early, never late. Never in the first half of the ride, never twice for one id, and not at all once
 * he has arrived (armed after arrival, or the first good fix already at the platform) or is clearly off the line.
 */
final class WakeLogic {
    static final double GOOD_ACC = 150;              // m: a coarser fix (cell, wifi) can't place him on the line
    static final double OFF_LINE_M = 400;            // a good fix farther than this from the track is not on this train
    static final long OFF_CANCEL_MS = 3 * 60_000L;   // off the line this long on good fixes: he got off / never boarded
    static final long FRESH_MS = 90_000L;            // a fix younger than this steers; older, the clock does
    static final double EARLY_MIN = 0.5;             // clock only: this much sooner than the lead
    static final long GRACE_MS = 3 * 60_000L;        // clock only: past arrival by this much, he is off the train
    static final double AT_PLATFORM_MIN = 0.3;       // scheduled minutes left that count as "at the destination"

    final String id;
    final long dep, at0;
    long at;
    double lead;
    double[][] line;

    long estAt, lastGood = -1, offSince = -1;
    double lastM = Double.NaN;
    boolean fired, done, sawBefore, away;
    String why = "";

    WakeLogic(String id, long dep, long at, double lead, double[][] line, boolean firedBefore) {
        this.id = id; this.dep = dep; this.at0 = at; this.at = at; this.estAt = at;
        this.lead = lead; this.line = line == null ? new double[0][] : line;
        this.fired = firedBefore;
        if (firedBefore) { done = true; why = "already rang"; }
    }

    /** the page sent the same ride again (delay changed): new arrival, keep what the fixes and the alarm already know */
    void update(long at, double lead, double[][] line, long now) {
        this.at = at; this.lead = lead;
        if (line != null && line.length > 0) this.line = line;
        if (lastGood < 0 || now - lastGood > FRESH_MS) estAt = at;
    }

    /** Native.wake(json): same id = the same ride refreshed (keeps its state); another id = a new plan, unless that one already rang */
    static WakeLogic arm(WakeLogic cur, String id, long dep, long at, double lead, double[][] line, java.util.Set<String> rang, long now) {
        if (cur != null && cur.id.equals(id)) { cur.update(at, lead, line, now); return cur; }
        return new WakeLogic(id, dep, at, lead, line, rang != null && rang.contains(id));
    }

    /** a location fix; true if the alarm should ring now */
    boolean fix(double lat, double lng, double acc, long t, long now) {
        if (done) return false;
        if (acc <= GOOD_ACC && t <= now + 5000 && now - t <= FRESH_MS && line.length >= 2) {
            double[] mo = match(lat, lng);
            double m = mo[0], off = mo[1];
            if (off > Math.max(OFF_LINE_M, acc * 2)) {
                // off the line for a while after it left: not on this train. Only held back, never ended: a fix back on the line revives it.
                // Before it leaves (cab to the station, walking in) being off the line means nothing.
                if (dep > 0 && now < dep) offSince = -1;
                else if (offSince < 0) offSince = t;
                else if (t - offSince >= OFF_CANCEL_MS) { away = true; why = "off the line"; return false; }
            } else {
                offSince = -1; away = false;
                if (m <= AT_PLATFORM_MIN && !sawBefore && !fired) { done = true; why = "already there"; return false; }
                if (m > lead) sawBefore = true;
                if (lastGood < 0 || t >= lastGood) {
                    lastGood = t; lastM = m;
                    estAt = t + Math.round(m * 60_000);
                }
            }
        }
        return step(now);
    }

    /** the clock; true if the alarm should ring now */
    boolean step(long now) {
        if (done) return false;
        boolean fresh = lastGood >= 0 && now - lastGood <= FRESH_MS;
        if (!fresh && lastGood < 0 && now > at + GRACE_MS) { done = true; why = "arrived (clock)"; return false; }
        if (!fresh && lastGood >= 0 && now > estAt + GRACE_MS) { done = true; why = "arrived (last fix)"; return false; }
        if (away) return false;
        if (dep > 0 && now < dep + (at0 - dep) / 2) return false;          // never in the first half of the ride
        double left = (estAt - now) / 60_000.0;
        if (left <= lead + (fresh ? 0 : EARLY_MIN)) { fired = true; done = true; why = fresh ? "gps" : "clock"; return true; }
        return false;
    }

    /** when it will ring by the clock alone (ms), for the "Wake-up at" line */
    long dueAt() { return estAt - Math.round(lead * 60_000); }

    /** {scheduled minutes before arrival at the nearest point of the line, metres off the line} */
    double[] match(double lat, double lng) {
        double kx = 111_320 * Math.cos(Math.toRadians(lat)), ky = 110_574;
        double best = Double.MAX_VALUE, bm = Double.NaN;
        for (int i = 0; i + 1 < line.length; i++) {
            double ax = line[i][1] * kx, ay = line[i][0] * ky, bx = line[i + 1][1] * kx, by = line[i + 1][0] * ky;
            double qx = lng * kx, qy = lat * ky, vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
            double u = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((qx - ax) * vx + (qy - ay) * vy) / l2));
            double dx = qx - ax - u * vx, dy = qy - ay - u * vy, d = Math.sqrt(dx * dx + dy * dy);
            if (d < best) { best = d; bm = line[i][2] + u * (line[i + 1][2] - line[i][2]); }
        }
        return new double[]{bm, best};
    }
}
