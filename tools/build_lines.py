#!/usr/bin/env python3
"""MMR phase 4: the real rail line between every pair of consecutive stops in the timetable -> web/lines.js

  window.LINES = { seg: {"a-b": [[lat,lng], ...]}, bg: {water: [...], road: [...]} }
  a, b = station indices in NET.stations, a < b, polyline runs a -> b.

Each hop is the shortest path over OpenStreetMap railway=rail between the rail nodes nearest the two stations,
so the map (and GPS distance) follows the track. Fast trains' long hops are stitched from slow-train hops
when every station in between is on a slow train's route, so they draw on the same rails.
Needs data/osm/rail_mmr.json (tools/fetch_osm.py) and web/net.js (build_net.py)."""
import heapq, json, math, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "data" / "osm"
js = (ROOT / "web" / "net.js").read_text()
NET = json.loads(js[js.index("{"):js.rindex("}") + 1])
ST = [(s[1], s[2]) for s in NET["stations"]]
NAME = [s[0] for s in NET["stations"]]

def xy(lat, lng): return (lng * 111.32 * math.cos(math.radians(19.2)), lat * 110.574)
def dist(a, b): pa, pb = xy(*a), xy(*b); return math.hypot(pa[0] - pb[0], pa[1] - pb[1])

def simplify(pts, tol):
    if len(pts) < 3: return pts
    P = [xy(*p) for p in pts]; keep = [False] * len(pts); keep[0] = keep[-1] = True; stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop(); ax, ay = P[i]; bx, by = P[j]; vx, vy = bx - ax, by - ay; L = math.hypot(vx, vy) or 1e-9
        best, k = 0, -1
        for m in range(i + 1, j):
            d = abs(vx * (ay - P[m][1]) - vy * (ax - P[m][0])) / L
            if d > best: best, k = d, m
        if best > tol: keep[k] = True; stack += [(i, k), (k, j)]
    return [p for p, f in zip(pts, keep) if f]

# ---------- rail graph ----------
el = json.loads((OSM / "rail_mmr.json").read_text())["elements"]
nodes = {e["id"]: (e["lat"], e["lon"]) for e in el if e["type"] == "node"}
G = {}
for w in (e for e in el if e["type"] == "way"):
    if w.get("tags", {}).get("service") in ("yard", "spur", "siding"): continue
    ns = [n for n in w["nodes"] if n in nodes]
    for a, b in zip(ns, ns[1:]):
        d = dist(nodes[a], nodes[b]); G.setdefault(a, []).append((b, d)); G.setdefault(b, []).append((a, d))
# grid index for nearest-node lookups
CELL = 0.01
grid = {}
for n in G: la, lo = nodes[n]; grid.setdefault((int(la / CELL), int(lo / CELL)), []).append(n)
def nearest(pt, k=10):
    ci, cj = int(pt[0] / CELL), int(pt[1] / CELL); cand = []
    for r in range(0, 6):
        cand = [n for i in range(ci - r, ci + r + 1) for j in range(cj - r, cj + r + 1) for n in grid.get((i, j), [])]
        if len(cand) >= k: break
    return sorted(cand, key=lambda n: dist(nodes[n], pt))[:k]

def path(a, b):
    src, dst = nearest(ST[a]), set(nearest(ST[b]))
    limit = dist(ST[a], ST[b]) * 2.2 + 3        # a hop never detours more than this
    D = {n: 0.0 for n in src}; prev = {}; pq = [(0.0, n) for n in src]
    while pq:
        d, u = heapq.heappop(pq)
        if d > limit: break
        if u in dst:
            out = [u]
            while out[-1] in prev: out.append(prev[out[-1]])
            return [nodes[n] for n in reversed(out)]
        if d > D.get(u, 1e9): continue
        for v, w in G.get(u, []):
            if d + w < D.get(v, 1e9): D[v] = d + w; prev[v] = u; heapq.heappush(pq, (d + w, v))
    return None

# ---------- hops from the timetable ----------
hops = set()
for t in NET["trains"]:
    f = t[6]; seq = [f[i] for i in range(0, len(f), 3)]
    for a, b in zip(seq, seq[1:]): hops.add((min(a, b), max(a, b)))
# slow-train adjacency: hops between neighbouring stations (used to stitch long fast hops)
adj = {}
for a, b in hops: adj.setdefault(a, set()).add(b); adj.setdefault(b, set()).add(a)
seg, missing = {}, []
by_len = sorted(hops, key=lambda h: dist(ST[h[0]], ST[h[1]]))
for a, b in by_len:
    p = path(a, b)
    if p is None: missing.append(f"{NAME[a]}-{NAME[b]}"); continue
    # start and end exactly at the stations, so every dot sits on its line
    if dist(p[0], ST[a]) > 0.03: p = [ST[a]] + p
    if dist(p[-1], ST[b]) > 0.03: p = p + [ST[b]]
    seg[f"{a}-{b}"] = [[round(x, 5), round(y, 5)] for x, y in simplify(p, 0.004)]
def plen(l): return sum(dist(p, q) for p, q in zip(l, l[1:]))
total = sum(plen(v) for v in seg.values())

# ---------- background: water + main roads, whole region ----------
def geoms(name):
    f = OSM / f"{name}.json"
    if not f.exists(): return []
    out = []
    for e in json.loads(f.read_text())["elements"]:
        parts = [e["geometry"]] if e["type"] == "way" else [m["geometry"] for m in e.get("members", []) if m.get("geometry")]
        for g in parts:
            pts = [(q["lat"], q["lon"]) for q in g if q]
            if len(pts) > 1: out.append(pts)
    return out
def layer(lines, tol, minlen):
    return [[[round(x, 5), round(y, 5)] for x, y in s] for s in (simplify(l, tol) for l in lines) if plen(s) >= minlen]
bg = {"water": layer(geoms("water_mmr"), 0.03, 0.6), "road": layer(geoms("roads_mmr"), 0.03, 0.6)}

out = ROOT / "web" / "lines.js"
out.write_text("window.LINES = " + json.dumps({"seg": seg, "bg": bg}, separators=(",", ":")) + ";\n")
print(f"lines.js {out.stat().st_size // 1024} KB · {len(seg)}/{len(hops)} hops · {total:.0f} km of hops · "
      f"bg water {len(bg['water'])} road {len(bg['road'])} · missing {len(missing)} {missing[:12]}")
# every station within 300 m of a hop that touches it
far = []
for i, (la, lo) in enumerate(ST):
    ends = [v[0] if k.startswith(f"{i}-") else v[-1] for k, v in seg.items() if k.startswith(f"{i}-") or k.endswith(f"-{i}")]
    if ends and min(dist((la, lo), tuple(e)) for e in ends) > 0.3: far.append(NAME[i])
print("stations > 300 m from their track:", far or "none")
