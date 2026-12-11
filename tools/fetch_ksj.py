"""国土数値情報から、地域カルテに使う2つを47都道府県分取得して小さくする。

- 500mメッシュ別将来推計人口（令和6年）→ data/ksj/mesh/<都道府県>.csv
  列: mesh, shicode, lat, lon, pop, pop75（2025年の総人口と75歳以上人口）
- 医療機関（P04、令和2年）→ data/ksj/p04/<都道府県>.json
  [{name, kind(1病院/2診療所/3歯科), addr, dept, lat, lon}]

出典: 国土交通省 国土数値情報（https://nlftp.mlit.go.jp/ksj/）
使い方: python tools/fetch_ksj.py [都道府県コード ...]
"""

import csv
import io
import json
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ksj"
MESH_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/m500r6/m500r6-24/500m_mesh_2024_{p}_GEOJSON.zip"
P04_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/P04/P04-20/P04-20_{p}_GML.zip"
UA = "Mozilla/5.0 (ksj-fetch)"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=600) as r:
        return r.read()


def geojson_in(zbytes):
    z = zipfile.ZipFile(io.BytesIO(zbytes))
    name = next(n for n in z.namelist() if n.lower().endswith(".geojson"))
    return json.loads(z.read(name))


def mesh(p):
    dst = OUT / "mesh" / f"{p}.csv"
    if dst.exists():
        return
    d = geojson_in(get(MESH_URL.format(p=p)))
    with dst.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["mesh", "shicode", "lat", "lon", "pop", "pop75"])
        for ft in d["features"]:
            pr = ft["properties"]
            pop = pr.get("PTN_2025") or 0
            if pop <= 0:
                continue
            ring = ft["geometry"]["coordinates"][0]
            lon = sum(x for x, _ in ring[:4]) / 4
            lat = sum(y for _, y in ring[:4]) / 4
            w.writerow([pr["MESH_ID"], pr["SHICODE"], round(lat, 5), round(lon, 5),
                        round(pop, 2), round(pr.get("PTD_2025") or 0, 2)])


def p04(p):
    dst = OUT / "p04" / f"{p}.json"
    if dst.exists():
        return
    d = geojson_in(get(P04_URL.format(p=p)))
    rows = []
    for ft in d["features"]:
        pr = ft["properties"]
        lon, lat = ft["geometry"]["coordinates"][:2]
        rows.append({"name": pr["P04_002"], "kind": pr["P04_001"], "addr": pr["P04_003"],
                     "dept": pr.get("P04_004") or "", "lat": round(lat, 6), "lon": round(lon, 6)})
    dst.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def main(prefs):
    (OUT / "mesh").mkdir(parents=True, exist_ok=True)
    (OUT / "p04").mkdir(parents=True, exist_ok=True)
    for p in prefs or [f"{i:02d}" for i in range(1, 48)]:
        for fn in (mesh, p04):
            try:
                fn(p)
                print(f"{p} {fn.__name__} ok", flush=True)
            except Exception as e:  # noqa: BLE001
                print(f"{p} {fn.__name__} 失敗: {e}", flush=True)
            time.sleep(0.5)


if __name__ == "__main__":
    main(sys.argv[1:])
