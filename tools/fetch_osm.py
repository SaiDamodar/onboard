#!/usr/bin/env python3
"""One-time fetch of the OpenStreetMap layers the map needs (rails, water, main roads) around
Thane-Vashi-Nerul, cached in data/osm/. build_data.py turns them into web/map.js.
Rerun only to refresh: python3 tools/fetch_osm.py [--force]"""
import sys, time, urllib.parse, urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "osm"
BBOX = "18.98,72.92,19.22,73.10"      # south, west, north, east
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
             "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
QUERIES = {
    # node ids needed to walk the track graph
    "rail": f'[out:json][timeout:90];way["railway"="rail"]({BBOX});out body;>;out skel qt;',
    "water": f'[out:json][timeout:90];(way["natural"="coastline"]({BBOX});way["natural"="water"]({BBOX});'
             f'relation["natural"="water"]({BBOX});way["waterway"="riverbank"]({BBOX});way["natural"="wetland"]["wetland"="mangrove"]({BBOX}););out geom qt;',
    "roads": f'[out:json][timeout:90];way["highway"~"^(motorway|trunk|primary|secondary)$"]({BBOX});out geom qt;',
    # street-level detail for the full-screen map (build_map.py keeps only what's near the track)
    "streets": f'[out:json][timeout:120];way["highway"~"^(tertiary|residential|unclassified|living_street)$"]({BBOX});out geom qt;',
}

def fetch(q):
    wait = 5
    for attempt in range(8):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(url, data=urllib.parse.urlencode({"data": q}).encode(),
                                         headers={"User-Agent": "local-train-timetable-build/1.0"})
            with urllib.request.urlopen(req, timeout=150) as r:
                body = r.read()
            if body.lstrip().startswith(b"{"):
                return body
            print("  busy:", url, body[:60])
        except Exception as e:
            print("  fail:", url, e)
        time.sleep(wait); wait = min(wait * 2, 60)
    raise SystemExit("Overpass unavailable, try later")

# whole suburban network: Dahanu Road (N) to Khopoli (S), Churchgate (W) to Kasara (E)
BIG = "18.75,72.70,20.05,73.52"
QUERIES.update({
    "rail_mmr": f'[out:json][timeout:180];way["railway"="rail"]({BIG});out body;>;out skel qt;',
    "water_mmr": f'[out:json][timeout:180];(way["natural"="coastline"]({BIG});way["natural"="water"]["water"~"river|lake|reservoir|lagoon"]({BIG});way["waterway"="riverbank"]({BIG}););out geom qt;',
    "roads_mmr": f'[out:json][timeout:180];way["highway"~"^(motorway|trunk|primary)$"]({BIG});out geom qt;',
})

for name, q in QUERIES.items():
    f = OUT / f"{name}.json"
    if f.exists() and "--force" not in sys.argv:
        print(name, "cached"); continue
    print("fetching", name)
    f.write_bytes(fetch(q)); print(" ", f.stat().st_size, "bytes")
