"""通学の推計に使う国土数値情報を取る。
- 500mメッシュ別将来推計人口（令和6年）の15〜19歳（PT03_2025）→ data/ksj/mesh15/<都道府県>.csv
  列: mesh, shicode, lat, lon, y15（2025年の15〜19歳）
- 学校（P29-23）のうち高等学校（P29_003=16004）→ data/ksj/p29/<都道府県>.json
  [{name, kind(1国立/2公立(都道府県)/3公立(市町村)/4私立), addr, lat, lon}]
- 鉄道（N02-24）→ data/ksj/n02/（線路と駅の GeoJSON）
出典: 国土交通省 国土数値情報（https://nlftp.mlit.go.jp/ksj/）
"""
import csv, io, json, sys, time, urllib.request, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ksj"
UA = "odpt-challenge-2026 data fetch"
MESH_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/m500r6/m500r6-24/500m_mesh_2024_{p}_GEOJSON.zip"
P29_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/P29/P29-23/P29-23_{p}_GML.zip"
N02_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-24/N02-24_GML.zip"


def get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=600) as r:
                return r.read()
        except Exception:  # noqa: BLE001
            if i == 2:
                raise
            time.sleep(5)


def geojson_in(z, suffix=".geojson"):
    with zipfile.ZipFile(io.BytesIO(z)) as zf:
        n = next(n for n in zf.namelist() if n.endswith(suffix))
        return json.loads(zf.read(n).decode("utf-8"))


def mesh15(p):
    dst = OUT / "mesh15" / f"{p}.csv"
    if dst.exists():
        return
    d = geojson_in(get(MESH_URL.format(p=p)))
    with open(dst, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["mesh", "shicode", "lat", "lon", "y15"])
        for ft in d["features"]:
            pr = ft["properties"]
            y = pr.get("PT03_2025") or 0
            if y <= 0:
                continue
            g = ft["geometry"]
            ring = g["coordinates"][0] if g["type"] == "Polygon" else g["coordinates"][0][0]
            lon = sum(c[0] for c in ring) / len(ring)
            lat = sum(c[1] for c in ring) / len(ring)
            w.writerow([pr["MESH_ID"], pr["SHICODE"], round(lat, 5), round(lon, 5), round(y, 2)])


def p29(p):
    dst = OUT / "p29" / f"{p}.json"
    if dst.exists():
        return
    d = geojson_in(get(P29_URL.format(p=p)))
    rows = []
    for ft in d["features"]:
        pr = ft["properties"]
        if pr.get("P29_003") != "16004":
            continue
        lon, lat = ft["geometry"]["coordinates"][:2]
        rows.append({"name": pr["P29_004"], "kind": int(pr["P29_006"] or 0), "addr": pr.get("P29_005") or "",
                     "city": pr.get("P29_001") or "", "lat": round(lat, 6), "lon": round(lon, 6)})
    dst.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def n02():
    dst = OUT / "n02"
    if (dst / "N02-24_Station.geojson").exists():
        return
    z = get(N02_URL)
    with zipfile.ZipFile(io.BytesIO(z)) as zf:
        for n in zf.namelist():
            if n.startswith("UTF-8/") and n.endswith(".geojson"):
                (dst / Path(n).name).write_bytes(zf.read(n))


def main():
    for d in ("mesh15", "p29", "n02"):
        (OUT / d).mkdir(parents=True, exist_ok=True)
    n02()
    prefs = sys.argv[1:] or [f"{i:02d}" for i in range(1, 48)]
    for p in prefs:
        for fn in (mesh15, p29):
            try:
                fn(p)
            except Exception as e:  # noqa: BLE001
                print(p, fn.__name__, "失敗", e)
        print(p, "ok", flush=True)


if __name__ == "__main__":
    main()
