#!/usr/bin/env python3
"""Road graph for two whole areas (Thane, Nerul) -> web/roads.js, so the app can route and
re-route on the phone with no internet and without sending anyone your position. OpenStreetMap (ODbL), whole areas, no address.
    python3 tools/build_roads.py [--force]     # --force downloads again; the raw download stays out of git
Format: ROADS = [{box:[s,w,n,e], n:[lat,lng,...] (1e-5 deg, delta), e:[[a, b, class, oneway, metres, [dlat,dlng,...] shape between], ...]}]
class: 0 trunk/motorway 1 primary 2 secondary 3 tertiary 4 unclassified/residential"""
import json, math, sys, time, urllib.parse, urllib.request
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data/osm/roads_door.json"
BOXES = [(19.165, 72.935, 19.285, 73.02), (18.995, 73.00, 19.065, 73.06)]
CLS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3, "unclassified": 4, "residential": 4, "living_street": 4}
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]

def fetch():
    kinds = "|".join(list(CLS) + [k + "_link" for k in ("motorway", "trunk", "primary", "secondary", "tertiary")])
    q = "[out:json][timeout:150];(" + "".join(f'way["highway"~"^({kinds})$"]({",".join(map(str, b))});' for b in BOXES) + ");out body;>;out skel qt;"
    for i in range(9):
        u = ENDPOINTS[i % 3]
        try:
            r = urllib.request.Request(u, data=urllib.parse.urlencode({"data": q}).encode(), headers={"User-Agent": "local-train-timetable-build/1.0"})
            body = urllib.request.urlopen(r, timeout=170).read()
            if body.lstrip().startswith(b"{") and len(body) > 100000: RAW.write_bytes(body); return
            print("busy", u, body[:80])
        except Exception as e: print("fail", u, e)
        time.sleep(10)
    raise SystemExit("Overpass unavailable, try later")

def metres(a, b): return math.hypot((a[0] - b[0]) * 111190, (a[1] - b[1]) * 111190 * math.cos(math.radians(a[0])))
def simplify(p, tol=6):
    if len(p) < 3: return p
    a, b = p[0], p[-1]; k = math.cos(math.radians(a[0])); X = lambda q: ((q[1] - a[1]) * 111190 * k, (q[0] - a[0]) * 111190)
    bx, by = X(b); L = math.hypot(bx, by) or 1e-9; best, at = 0, 0
    for i in range(1, len(p) - 1):
        x, y = X(p[i]); t = max(0, min(1, (x * bx + y * by) / L / L)); d = math.hypot(x - t * bx, y - t * by)
        if d > best: best, at = d, i
    return [a, b] if best <= tol else simplify(p[:at + 1], tol)[:-1] + simplify(p[at:], tol)

def build(box, ways, pos):
    use = {}
    ways = [w for w in ways if any(box[0] <= pos[n][0] <= box[2] and box[1] <= pos[n][1] <= box[3] for n in w["nodes"] if n in pos)]
    for w in ways:
        ns = w["nodes"]
        for i, n in enumerate(ns): use[n] = use.get(n, 0) + (2 if i in (0, len(ns) - 1) else 1)
    E = []
    for w in ways:
        t = w["tags"]; ow = t.get("oneway"); ow = 1 if ow in ("yes", "1", "true") or (ow is None and (t.get("junction") == "roundabout" or t["highway"] == "motorway")) else -1 if ow == "-1" else 0
        ns = [n for n in w["nodes"] if n in pos]; ns = ns[::-1] if ow == -1 else ns
        if t.get("access") in ("no",) or t.get("motor_vehicle") == "no": continue
        c = CLS[t["highway"].replace("_link", "")]; s = 0
        for i in range(1, len(ns)):
            if use[ns[i]] > 1 or i == len(ns) - 1: E.append((ns[s], ns[i], c, 1 if ow else 0, [pos[n] for n in ns[s:i + 1]])); s = i
    # largest connected part only: a stray lane must never be the nearest road
    adj = {}
    for a, b, *_ in E: adj.setdefault(a, []).append(b); adj.setdefault(b, []).append(a)
    seen, best = set(), []
    for n in adj:
        if n in seen: continue
        st, comp = [n], []; seen.add(n)
        while st:
            x = st.pop(); comp.append(x)
            for y in adj[x]:
                if y not in seen: seen.add(y); st.append(y)
        if len(comp) > len(best): best = comp
    ix = {n: i for i, n in enumerate(sorted(best, key=lambda n: (round(pos[n][0], 2), pos[n][1])))}
    q = lambda p: (round(p[0] * 1e5), round(p[1] * 1e5)); nodes, pl = [], (0, 0)
    for n in ix: c = q(pos[n]); nodes += [c[0] - pl[0], c[1] - pl[1]]; pl = c
    edges = []
    for a, b, c, ow, sh in E:
        if a not in ix or a == b: continue
        m = round(sum(metres(sh[i], sh[i + 1]) for i in range(len(sh) - 1))); mid, pl = [], q(sh[0])
        for p in simplify(sh)[1:-1]: r = q(p); mid += [r[0] - pl[0], r[1] - pl[1]]; pl = r
        edges.append([ix[a], ix[b], c, ow, m, mid])
    print(box, len(ix), "junctions", len(edges), "roads")
    return {"box": box, "n": nodes, "e": edges}

if __name__ == "__main__":
    if "--force" in sys.argv or not RAW.exists(): fetch()
    d = json.loads(RAW.read_text())["elements"]
    pos = {e["id"]: (e["lat"], e["lon"]) for e in d if e["type"] == "node"}; ways = [e for e in d if e["type"] == "way"]
    out = "window.ROADS=" + json.dumps([build(b, ways, pos) for b in BOXES], separators=(",", ":")) + ";\n"
    (ROOT / "web/roads.js").write_text(out); print(len(out), "bytes")
