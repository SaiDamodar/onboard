#!/usr/bin/env python3
"""Cut the Thane <-> Nerul slice out of the rush-hour timetable DB into web/data.js.

Source: data/mumbai_trains.db from https://github.com/SphericalKat/rush-hour
(MIT, parsed from Central Railway timetable PDFs). Refresh: download a newer
backend/mumbai_trains.db over data/mumbai_trains.db and rerun this script.

Legs written (times are minutes after midnight, 0..1439):
  TN  Thane -> Nerul   (Thane-start trains to Nerul, plus Thane -> Panvel through Nerul)
  NT  Nerul -> Thane   (Nerul-start trains, plus Panvel -> Thane through Nerul)
  TV  Thane -> Vashi   (Trans-Harbour)      VN  Vashi -> Nerul  (Harbour, change at Vashi)
  NV  Nerul -> Vashi   (Harbour)            VT  Vashi -> Thane  (Trans-Harbour)
Each train: [number, depart, arrive, platform_at_departure, origin, destination, runs_on, flags, stops]
stops: [[station_index_into_TT.stations, minute, platform, door_side L/R/B], ...] full route.
flags: "L" ladies coaches (3 coaches at the Thane end), "A" AC.
Platforms at Nerul for Nerul-start trains are "1|2" (checked by hand); the PDF data says 1.
"""
import json
import sqlite3
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
DB = HERE / "data" / "mumbai_trains.db"
OUT = HERE / "web" / "data.js"


def nice(name):
    return name if len(name) <= 4 else name.title().replace(" Cbd", " CBD")


STATIONS = []


def sidx(name):
    name = nice(name)
    if name not in STATIONS:
        STATIONS.append(name)
    return STATIONS.index(name)


def route(cur, tid):
    q = """select s.name, st.departure, coalesce(st.platform,''), coalesce(st.side,'')
           from stops st join stations s on s.id = st.station_id
           where st.train_id = ? order by st.stop_sequence"""
    return [[sidx(n), m, pf, side] for n, m, pf, side in cur.execute(q, (tid,))]


def borrow(cur, num, sister, dep, station):
    """Stops for a midnight-truncated train: copy a sister train's route, shifted so it leaves `station` at `dep`."""
    tid = cur.execute("select id from trains where number = ? and line_id = 4", (sister,)).fetchone()[0]
    r = route(cur, tid)
    base = next(m for i, m, _, _ in r if STATIONS[i] == station)
    return [[i, (m - base + dep) % 1440, pf, side] for i, m, pf, side in r]


def leg(cur, a, b, lines):
    q = f"""
    select t.id, t.number, sa.departure, sb.departure, coalesce(sa.platform,''), t.origin, t.destination,
           t.runs_on, t.note, t.is_ac
    from trains t
    join stations A on A.name = ? join stations B on B.name = ?
    join stops sa on sa.train_id = t.id and sa.station_id = A.id
    join stops sb on sb.train_id = t.id and sb.station_id = B.id
    where sb.stop_sequence > sa.stop_sequence and t.line_id in ({",".join("?" * len(lines))})
    order by sa.departure"""
    rows = []
    for tid, num, dep, arr, pf, org, dst, runs, note, ac in cur.execute(q, (a, b, *lines)).fetchall():
        flags = ("L" if "ladies" in (note or "").lower() else "") + ("A" if ac else "")
        rows.append([num, dep, arr, pf, nice(org), nice(dst), runs, flags, route(cur, tid)])
    return rows


# rush-hour's parser drops the before-midnight stops of trains that cross 00:00, so these
# four vanish from the Thane/Nerul legs. Times checked by hand, 7 Dec 2026;
# arrivals = the DB's after-midnight stops (ride is 29 min on every train on this stretch).
MIDNIGHT_PATCH = {
    # leg: [row..., (sister train with the same stopping pattern, station the dep time is at)]
    "TN": [(["99071", 1394, 1423, "9|10", "Thane", "Panvel", "daily", ""], ("99069", "Thane")),
           (["99073", 1412, 1, "9|10", "Thane", "Panvel", "daily", ""], ("99069", "Thane"))],
    "TV": [(["99519", 1425, 14, "9|10", "Thane", "Vashi", "daily", ""], ("99517", "Thane"))],
    "NT": [(["99074", 1421, 10, "2", "Panvel", "Thane", "daily", ""], ("99072", "Nerul"))],
}


def main():
    con = sqlite3.connect(DB)
    cur = con.cursor()
    lines = {name: lid for lid, name in cur.execute("select id, short_name from lines")}
    TH, HB = lines["CR-TH"], lines["CR-HB"]
    data = {
        "built": date.today().isoformat(),
        "source": "rush-hour timetable DB (Central Railway PDFs)",
        "TN": leg(cur, "THANE", "NERUL", [TH]),
        "NT": leg(cur, "NERUL", "THANE", [TH]),
        "TV": leg(cur, "THANE", "VASHI", [TH]),
        "VN": leg(cur, "VASHI", "NERUL", [HB]),
        "NV": leg(cur, "NERUL", "VASHI", [HB]),
        "VT": leg(cur, "VASHI", "THANE", [TH]),
    }
    for k, extra in MIDNIGHT_PATCH.items():
        have = {r[0] for r in data[k]}
        data[k] += [r + [borrow(cur, r[0], sis, r[1], at)] for r, (sis, at) in extra if r[0] not in have]
        data[k].sort(key=lambda r: r[1])
    for r in data["NT"]:
        if r[4] == "Nerul":
            r[3] = "1|2"
    data["stations"] = STATIONS
    # station coordinates (from the same DB, OpenStreetMap-derived) for GPS tracking
    data["coords"] = {}
    for name, lat, lng in cur.execute("select name, lat, lng from stations where lat is not null"):
        if nice(name) in STATIONS:
            data["coords"][nice(name)] = [round(lat, 6), round(lng, 6)]
    OUT.write_text("window.TT = " + json.dumps(data, separators=(",", ":")) + ";\n")
    print(OUT, {k: len(v) for k, v in data.items() if isinstance(v, list)})


if __name__ == "__main__":
    main()
