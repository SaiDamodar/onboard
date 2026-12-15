#!/usr/bin/env python3
"""MMR phase 1: the whole suburban network -> web/net.js (see PLAN-MMR.md).

net = {
  built, source,
  stations: [[name, lat, lng, code], ...],           index = station id used everywhere below
  lines:    [[short, name], ...],
  runs:     ["daily", "not_sunday", ...],            runs_on codes
  pfs:      ["", "1", "9|10", ...],                  platform strings (stops store an index)
  change:   {stationIndex: minutes},                 change time where it isn't the default
  trains:   [[number, lineIdx, flags, runsIdx, origin, dest, [st, min, pfIdx, st, min, pfIdx, ...]], ...]
            flags: F fast, A AC, L ladies coaches, R rebuilt (pre-midnight stops estimated from a sister train)
}
Stations shared by two lines (Thane, Dadar, Kurla, Andheri, Vashi...) are one index: a change happens there.

Midnight repair: the source parser drops the stops before 00:00 of trains that cross midnight
(97 trains). Each is rebuilt from a sister train on the same line with the same origin/destination
and speed whose route ends with the surviving stops: the sister's earlier stops are copied, shifted
so the first surviving stop lines up.
"""
import json
import sqlite3
from collections import Counter
from datetime import date
from pathlib import Path

from tools.metro import add_metro

HERE = Path(__file__).resolve().parent
DB = HERE / "data" / "mumbai_trains.db"
OUT = HERE / "web" / "net.js"

# minutes to change trains, where it's more than the default 4 (bridges between far-apart platforms)
CHANGE = {"Dadar": 7, "Kurla": 6, "Thane": 6, "Andheri": 6, "Bandra": 5, "Panvel": 6, "Vashi": 5,
          "Belapur CBD": 5, "Kalyan": 5, "CSMT": 5, "Mahim Jn": 5, "Nerul": 4}


def nice(name):
    n = name if name in ("CSMT",) else name.title()
    return n.replace(" Cbd", " CBD").replace(" Jn", " Jn").replace("Gtb ", "GTB ")


def main():
    con = sqlite3.connect(DB)
    cur = con.cursor()
    st_rows = cur.execute("select id, name, lat, lng, coalesce(code,'') from stations order by id").fetchall()
    sidx = {sid: i for i, (sid, *_r) in enumerate(st_rows)}
    stations = [[nice(n), round(lat, 6), round(lng, 6), code] for _, n, lat, lng, code in st_rows]
    lines = cur.execute("select id, short_name, name from lines order by id").fetchall()
    lidx = {lid: i for i, (lid, *_r) in enumerate(lines)}

    trains = {}
    for tid, line, num, fast, ac, runs, org, dst, note in cur.execute(
            "select id, line_id, number, is_fast, is_ac, runs_on, origin, destination, note from trains"):
        trains[tid] = dict(id=tid, line=line, num=num, fast=fast, ac=ac, runs=runs, org=org, dst=dst, note=note or "", stops=[])
    name_of = {sid: n for sid, n, *_r in st_rows}
    for tid, sid, dep, pf in cur.execute("select train_id, station_id, departure, coalesce(platform,'') from stops order by train_id, stop_sequence"):
        trains[tid]["stops"].append([sid, dep, pf])

    # ---------- midnight repair ----------
    def complete(t): return t["stops"] and name_of[t["stops"][0][0]] == t["org"]
    rebuilt, dropped = 0, []
    for t in trains.values():
        if complete(t): continue
        tail = [s[0] for s in t["stops"]]
        best = None
        for o in trains.values():
            if o is t or not complete(o) or o["line"] != t["line"] or o["org"] != t["org"] or o["dst"] != t["dst"] or o["fast"] != t["fast"]:
                continue
            seq = [s[0] for s in o["stops"]]
            if len(seq) > len(tail) and seq[-len(tail):] == tail:
                best = o; break
        if not best:
            dropped.append(t["num"]); t["stops"] = []; continue
        k = len(best["stops"]) - len(tail)
        base = best["stops"][k][1]                       # sister's time at the first surviving stop
        head = [[sid, (m - base + t["stops"][0][1]) % 1440, pf] for sid, m, pf in best["stops"][:k]]
        t["stops"] = head + t["stops"]; t["rebuilt"] = True; rebuilt += 1

    # ---------- duplicates: the same train filed on two lines, one copy partial ----------
    by_num = {}
    for t in trains.values(): by_num.setdefault(t["num"], []).append(t)
    dupes = 0
    for group in by_num.values():
        if len(group) < 2: continue
        sets = [{(sid, m) for sid, m, _ in t["stops"]} for t in group]
        for i, t in enumerate(group):
            if any(j != i and sets[i] <= sets[j] and (sets[i] != sets[j] or j < i) for j in range(len(group))):
                t["stops"] = []; dupes += 1

    # ---------- pack ----------
    runs = sorted({t["runs"] for t in trains.values()})
    pfs = [""] + sorted({s[2] for t in trains.values() for s in t["stops"]} - {""})
    pfi = {p: i for i, p in enumerate(pfs)}
    out = []
    for t in sorted(trains.values(), key=lambda t: (t["line"], t["stops"][0][1] if t["stops"] else 0)):
        if len(t["stops"]) < 2: continue
        flags = ("F" if t["fast"] else "") + ("A" if t["ac"] else "") + ("L" if "ladies" in t["note"].lower() else "") + ("R" if t.get("rebuilt") else "")
        flat = []
        for sid, m, pf in t["stops"]: flat += [sidx[sid], m, pfi[pf]]
        out.append([t["num"], lidx[t["line"]], flags, runs.index(t["runs"]), nice(t["org"]), nice(t["dst"]), flat])
    change = {i: CHANGE[s[0]] for i, s in enumerate(stations) if s[0] in CHANGE}
    net = dict(built=date.today().isoformat(), source="rush-hour timetable DB (Central & Western Railway PDFs)",
               stations=stations, lines=[[s, n] for _, s, n in lines], runs=runs, pfs=pfs, change=change, trains=out)
    rail_n = len(stations)
    segs = add_metro(net)       # Mumbai Metro + Navi Mumbai Metro (tools/metro.py, ODbL feed)
    net["source"] += "; metro: India Metro GTFS (metro.reclaim.city), ODbL"
    OUT.write_text("window.NET = " + json.dumps(net, separators=(",", ":")) + ";\n")
    # metro track into web/lines.js (rail pieces there come from tools/build_lines.py and stay as they are)
    lf = HERE / "web" / "lines.js"; lt = lf.read_text(); L = json.loads(lt[lt.index("{"):lt.rindex("}") + 1])
    L["seg"] = {k: v for k, v in L["seg"].items() if max(map(int, k.split("-"))) < rail_n}
    L["seg"].update(segs)
    lf.write_text("window.LINES = " + json.dumps(L, separators=(",", ":")) + ";\n")
    print(f"{OUT.name}: {OUT.stat().st_size // 1024} KB · {len(stations)} stations · {len(out)} trains "
          f"· {sum(len(t[6]) // 3 for t in out)} stops · rebuilt {rebuilt} · unrepairable {len(dropped)} · duplicate copies removed {dupes}")
    print("per line:", dict(Counter(net["lines"][t[1]][1] for t in out)), "· metro patterns", len(net["metro"]))


if __name__ == "__main__":
    main()
