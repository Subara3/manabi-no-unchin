"""時刻表データの抜けを見つけるための「答え合わせ用」データを国土数値情報から取得する。

- バス停留所（P11、令和4年）→ data/ksj/busstops.csv  列: lat, lon
  詳細 → data/ksj/busstops_detail.tsv  列: lat, lon, name, operator, type（1民間路線 2公営 3コミュニティ 4デマンド 5その他）
- 鉄道駅（N02、令和6年）    → data/ksj/stations.csv  列: lat, lon, operator, line, name

出典: 国土交通省 国土数値情報（https://nlftp.mlit.go.jp/ksj/）
使い方: python tools/fetch_transit_ref.py
"""

import csv
import io
import json
import re
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ksj"
P11 = "https://nlftp.mlit.go.jp/ksj/gml/data/P11/P11-22/P11-22_{p}_GML.zip"
N02 = "https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-24/N02-24_GML.zip"
UA = "Mozilla/5.0 (ksj-fetch)"
POS = re.compile(rb"<gml:pos>\s*([\d.]+)\s+([\d.]+)\s*</gml:pos>")


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=600) as r:
        return zipfile.ZipFile(io.BytesIO(r.read()))


def main():
    dst = OUT / "busstops.csv"
    if not dst.exists():
        rows = []
        for i in range(1, 48):
            p = f"{i:02d}"
            z = get(P11.format(p=p))
            name = next(n for n in z.namelist() if n.endswith(".xml") and "META" not in n)
            pts = POS.findall(z.read(name))
            rows += [(round(float(a), 6), round(float(b), 6)) for a, b in pts]
            print(f"{p} バス停 {len(pts)}", flush=True)
            time.sleep(0.5)
        with dst.open("w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(["lat", "lon"])
            w.writerows(rows)

    # 事業者名・種別つき（穴の一覧用）。名前に「,」が入るのでTSV
    dst = OUT / "busstops_detail.tsv"
    if not dst.exists():
        with dst.open("w", encoding="utf-8") as f:
            f.write("lat\tlon\tname\toperator\ttype\n")
            for i in range(1, 48):
                z = get(P11.format(p=f"{i:02d}"))
                name = next(n for n in z.namelist() if n.endswith(".xml") and "META" not in n)
                x = z.read(name).decode("utf-8")
                pos = {m.group(1): (m.group(2), m.group(3)) for m in re.finditer(r'<gml:Point gml:id="([^"]+)">\s*<gml:pos>\s*([\d.]+)\s+([\d.]+)', x)}
                for m in re.finditer(r'<ksj:BusStop .*?</ksj:BusStop>', x, re.S):
                    b = m.group(0)
                    ref = re.search(r'xlink:href="#([^"]+)"', b).group(1)
                    g = lambda t: (re.search(f"<ksj:{t}>(.*?)</ksj:{t}>", b) or [None, ""])[1].replace("\t", " ")
                    types = sorted(set(re.findall(r"<ksj:brt>(\d)</ksj:brt>", b)))
                    lat, lon = pos[ref]
                    f.write(f"{lat}\t{lon}\t{g('bsn')}\t{g('boc')}\t{'/'.join(types)}\n")
                print(f"{i:02d} 詳細ok", flush=True)
                time.sleep(0.5)

    dst = OUT / "stations.csv"
    if not dst.exists():
        z = get(N02)
        name = next(n for n in z.namelist() if n.replace("\\", "/").endswith("UTF-8/N02-24_Station.geojson"))
        d = json.loads(z.read(name))
        with dst.open("w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(["lat", "lon", "operator", "line", "name"])
            for ft in d["features"]:
                pr = ft["properties"]
                cs = ft["geometry"]["coordinates"]
                lon, lat = cs[len(cs) // 2]
                w.writerow([round(lat, 6), round(lon, 6), pr.get("N02_004", ""), pr.get("N02_003", ""), pr.get("N02_005", "")])
        print(f"駅 {len(d['features'])}")


if __name__ == "__main__":
    main()
