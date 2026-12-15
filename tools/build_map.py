#!/usr/bin/env python3
"""data/osm/*.json -> web/map.js
  TRACK[leg]  the real rail line between two stations (shortest path over OSM railway=rail),
              so GPS distance is measured along the rails, not straight lines or roads.
  BG          simplified water / road / other-rail outlines for the faint background map.
Coordinates are [lat, lng] rounded to 5 decimals (~1 m)."""
import heapq, json, math, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "data" / "osm"
js = (ROOT / "web" / "data.js").read_text()
COORDS = json.loads(js[js.index("{"):js.rindex("}") + 1])["coords"]
LEGS = [("Thane", "Nerul"), ("Thane", "Vashi"), ("Vashi", "Nerul")]

def xy(lat, lng): return (lng * 111.32 * math.cos(math.radians(19.1)), lat * 110.574)   # km
def dist(a, b): pa, pb = xy(*a), xy(*b); return math.hypot(pa[0] - pb[0], pa[1] - pb[1])

def simplify(pts, tol_km):
    """Douglas-Peucker on [lat,lng] points."""
    if len(pts) < 3: return pts
    P = [xy(*p) for p in pts]
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = P[i]; bx, by = P[j]; vx, vy = bx - ax, by - ay; L = math.hypot(vx, vy) or 1e-9
        best, k = 0, -1
        for m in range(i + 1, j):
            d = abs(vx * (ay - P[m][1]) - vy * (ax - P[m][0])) / L
            if d > best: best, k = d, m
        if best > tol_km: keep[k] = True; stack += [(i, k), (k, j)]
    return [p for p, f in zip(pts, keep) if f]

def r5(pts): return [[round(a, 5), round(b, 5)] for a, b in pts]

# ---------- rail graph ----------
rail = json.loads((OSM / "rail.json").read_text())["elements"]
nodes = {e["id"]: (e["lat"], e["lon"]) for e in rail if e["type"] == "node"}
ways = [e for e in rail if e["type"] == "way"]
G = {}
for w in ways:
    ns = [n for n in w["nodes"] if n in nodes]
    for a, b in zip(ns, ns[1:]):
        d = dist(nodes[a], nodes[b]); G.setdefault(a, []).append((b, d)); G.setdefault(b, []).append((a, d))

def nearest(pt, k=12):
    return sorted(G, key=lambda n: dist(nodes[n], pt))[:k]

def path(a, b):
    """Shortest rail path between any of the nodes near station a and near station b."""
    src, dst = nearest(COORDS[a]), set(nearest(COORDS[b]))
    D = {n: 0.0 for n in src}; prev = {}; pq = [(0.0, n) for n in src]
    while pq:
        d, u = heapq.heappop(pq)
        if u in dst:
            out = [u]
            while out[-1] in prev: out.append(prev[out[-1]])
            return [nodes[n] for n in reversed(out)]
        if d > D.get(u, 1e9): continue
        for v, w in G.get(u, []):
            if d + w < D.get(v, 1e9): D[v] = d + w; prev[v] = u; heapq.heappush(pq, (d + w, v))
    raise SystemExit(f"no rail path {a}->{b}")

def polylen(pts): return sum(dist(p, q) for p, q in zip(pts, pts[1:]))

track = {}
for a, b in LEGS:
    p = simplify(path(a, b), 0.004)
    track[f"{a}-{b}"] = r5(p)
    print(f"track {a}-{b}: {polylen(p):.2f} km, {len(p)} pts")

# ---------- background ----------
def geoms(name, keep):
    out = []
    for e in json.loads((OSM / f"{name}.json").read_text())["elements"]:
        if not keep(e.get("tags", {})): continue
        parts = [e["geometry"]] if e["type"] == "way" else [m["geometry"] for m in e.get("members", []) if m.get("geometry")]
        for g in parts:
            pts = [(q["lat"], q["lon"]) for q in g if q]
            if len(pts) > 1: out.append(pts)
    return out

def layer(lines, tol, minlen):
    res = []
    for l in lines:
        s = simplify(l, tol)
        if polylen(s) >= minlen: res.append(r5(s))
    return res

on_track = {tuple(p) for t in track.values() for p in t}
# street detail only near the line (full-screen map), so the file stays small
TRK = [xy(*p) for t in track.values() for p in t]
def near(l, km=1.3):
    for p in l[::3] + [l[-1]]:
        q = xy(*p)
        if any(abs(q[0] - a) < km and abs(q[1] - b) < km for a, b in TRK): return True
    return False

bg = {
    "water": layer(geoms("water", lambda t: t.get("natural") in ("coastline", "water") or t.get("waterway") == "riverbank"), 0.008, 0.2),
    "road": layer(geoms("roads", lambda t: True), 0.006, 0.15),
    "street": layer([l for l in geoms("streets", lambda t: True) if near(l)], 0.006, 0.12),
    "rail": layer([[nodes[n] for n in w["nodes"] if n in nodes] for w in ways if not w.get("tags", {}).get("service")], 0.015, 0.5),
}
for k, v in bg.items(): print(k, len(v), "lines", sum(len(x) for x in v), "pts")
(ROOT / "web" / "map.js").write_text("window.MAP = " + json.dumps({"track": track, "bg": bg}, separators=(",", ":")) + ";\n")
print("web/map.js", (ROOT / "web" / "map.js").stat().st_size, "bytes")
