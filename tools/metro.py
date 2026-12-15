"""Mumbai Metro + Navi Mumbai Metro into the network (called by build_net.py).

Source: data/metro/mumbai-metro-gtfs.zip, the "mumbai-india-metro" GTFS feed from
github.com/reclaimchennai/India_GTFS (India Metro, metro.reclaim.city): operators' timetables and headways,
stations and track from OpenStreetMap. Licence: ODbL. Attribution shown in the app's About text.

What it adds to NET (rail indices are untouched; metro stations are appended after them):
  stations  metro stations; a name that clashes with a nearby rail station gets " Metro" (Ghatkopar Metro)
  lines     one per metro line (Metro 1, Metro 2A, ...)
  trains    every metro trip; headway-based trips (frequencies.txt) are expanded into single trips
  change    minutes to change between two metro lines at one station (transfers.txt)
  walk      [[a, b, minutes], ...] walking links metro <-> rail within WALK_M metres, both directions
and returns the track between consecutive metro stops (from the feed's shapes) for web/lines.js.
Monorail is in the feed but has no running service (calendar NONE), so it is left out.
"""
import csv
import io
import math
import zipfile
from pathlib import Path

ZIP = Path(__file__).resolve().parent.parent / "data" / "metro" / "mumbai-metro-gtfs.zip"
WALK_M = 760            # metro <-> rail walking links up to this distance...
WALK_EXTRA = {("dahisar_east", "Dahisar")}   # ...plus known interchanges a little further away
LINE = {"l1": "Metro 1", "2a": "Metro 2A", "2b": "Metro 2B", "l3": "Metro 3", "red": "Metro 7", "nm1": "NM Metro 1"}
LONG = {"l1": "Metro Line 1 (Blue)", "2a": "Metro Line 2A (Yellow)", "2b": "Metro Line 2B (Yellow)",
        "l3": "Metro Line 3 (Aqua)", "red": "Metro Line 7 (Red)", "nm1": "Navi Mumbai Metro Line 1"}
RUNS = {"MF": "weekdays_only", "SA": "saturday_only", "SU": "sunday_only"}


def dist(a, b, c, d):
    return 6371000 * math.hypot(math.radians(d - b) * math.cos(math.radians(a)), math.radians(c - a))


def walk_min(m):
    # 4.5 km/h along streets (1.3 x straight line), plus 3 min for stairs, gates and finding the way
    return max(4, round(m * 1.3 / 75) + 3)


def hm(s):
    h, m, *_ = s.split(":")
    return int(h) * 60 + int(m)


def add_metro(net):
    z = zipfile.ZipFile(ZIP)
    rd = lambda n: list(csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")))
    stops = {s["stop_id"]: s for s in rd("stops.txt")}
    trips = {t["trip_id"]: t for t in rd("trips.txt") if t["route_id"] in LINE and t["service_id"] in RUNS}
    times = {}
    for r in rd("stop_times.txt"):
        if r["trip_id"] in trips:
            times.setdefault(r["trip_id"], []).append((int(r["stop_sequence"]), r["stop_id"], hm(r["departure_time"])))
    freq = {}
    for f in rd("frequencies.txt"):
        freq.setdefault(f["trip_id"], []).append((hm(f["start_time"]), hm(f["end_time"]), int(f["headway_secs"]) // 60))

    # one station per physical place: platforms of two lines share their parent (andheri_west:l1 + :2a)
    group = lambda sid: stops[sid]["parent_station"] or sid.split(":")[0]
    used = {group(s) for ts in times.values() for _, s, _ in ts}
    rail = net["stations"]
    R = len(rail)
    rail_names = {s[0].lower() for s in rail}
    codes = {s[3] for s in rail}
    idx, walk = {}, []
    for g in sorted(used):
        sid = g if g in stops else next(s for s in stops if group(s) == g)
        s = stops[sid]
        la, lo = float(s["stop_lat"]), float(s["stop_lon"])
        near = sorted(((dist(la, lo, r[1], r[2]), i) for i, r in enumerate(rail)))[:3]
        name = s["stop_name"].replace(" (East)", " East").replace(" (West)", " West")
        key = lambda n: "".join(sorted(w for w in n.lower().replace("laxmi", "lakshmi").replace("santacruz", "santa cruz").split()))
        if near[0][0] < 900 and key(name) == key(rail[near[0][1]][0]):
            name = rail[near[0][1]][0]           # same place, the rail spelling (CBD Belapur -> Belapur CBD)
        if name.lower() in rail_names:
            name += " Metro"
        code = "".join(w[0] for w in name.split()).upper()[:3] + "M"
        while code in codes: code = code[:-1] + chr(ord(code[-1]) + 1) if code[-1] != "M" else code + "2"
        codes.add(code)
        idx[g] = len(rail)
        rail.append([name, round(la, 6), round(lo, 6), code])
        for m, i in near:
            if m <= WALK_M or (g, rail[i][0]) in WALK_EXTRA:
                w = walk_min(m)
                walk += [[idx[g], i, w], [i, idx[g], w]]

    # minutes to change between metro lines at one station (transfers.txt is in seconds)
    for t in rd("transfers.txt"):
        a, b = group(t["from_stop_id"]), group(t["to_stop_id"])
        if a == b and a in idx:
            net["change"][idx[a]] = max(net["change"].get(idx[a], 0), -(-int(t["min_transfer_time"] or 240) // 60))

    lines0 = len(net["lines"])
    order = list(LINE)
    net["lines"] += [[LINE[k], LONG[k]] for k in order]
    for r in RUNS.values():
        if r not in net["runs"]: net["runs"].append(r)
    # compact: one row per stop pattern, [num, line, flags, runs, origin, dest, [st, minutes from start, 0, ...], [start times]]
    # (web/router.js expands it into single trips; ~1 MB smaller than listing every trip)
    pats, added = {}, 0
    for tid, ts in times.items():
        t = trips[tid]
        ts.sort()
        seq = [(idx[group(s)], m) for _, s, m in ts]
        first = seq[0][1]
        flat = []
        for st, m in seq: flat += [st, m - first, 0]
        starts = [st for a, b, h in freq[tid] for st in range(a, b, max(1, h))] if tid in freq else [first]
        key = (t["route_id"], t["service_id"], tuple(flat))
        if key not in pats:
            pats[key] = [LINE[t["route_id"]], lines0 + order.index(t["route_id"]), "M", net["runs"].index(RUNS[t["service_id"]]),
                         rail[seq[0][0]][0], rail[seq[-1][0]][0], flat, []]
        pats[key][7] += starts
        added += len(starts)
    for v in pats.values(): v[7] = sorted(set(m % 1440 for m in v[7]))
    net["metro"] = list(pats.values())
    net["walk"] = walk

    # track between consecutive stops, cut from the trip's shape
    shapes = {}
    for p in rd("shapes.txt"):
        shapes.setdefault(p["shape_id"], []).append((int(p["shape_pt_sequence"]), float(p["shape_pt_lat"]), float(p["shape_pt_lon"])))
    segs = {}
    for tid, ts in times.items():
        sh = sorted(shapes.get(trips[tid]["shape_id"], []))
        if len(sh) < 2: continue
        pts = [(la, lo) for _, la, lo in sh]
        def near_i(la, lo, after):
            return min(range(after, len(pts)), key=lambda i: dist(la, lo, *pts[i]))
        k = 0
        for (_, s1, _), (_, s2, _) in zip(ts, ts[1:]):
            a, b = idx[group(s1)], idx[group(s2)]
            key = f"{min(a, b)}-{max(a, b)}"
            i = near_i(float(stops[s1]["stop_lat"]), float(stops[s1]["stop_lon"]), k)
            j = near_i(float(stops[s2]["stop_lat"]), float(stops[s2]["stop_lon"]), i)
            k = j
            if key in segs or j <= i: continue
            line = [rail[a][1:3]] + [[round(la, 5), round(lo, 5)] for la, lo in pts[i:j + 1]] + [rail[b][1:3]]
            segs[key] = line if a < b else line[::-1]
    print(f"metro: {len(rail) - R} stations, {added} trips, {len(walk) // 2} walking links, {len(segs)} track pieces")
    return segs
