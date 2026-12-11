"""時刻表データの穴の一覧を作る。

国土数値情報のバス停留所（P11、令和4年）と鉄道駅（N02、令和6年）のうち、
近く（バス停200m・駅400m）にGTFSデータリポジトリの停留所がないものを「穴」として、
事業者ごと・市区町村ごとに集計する。

出力:
  web/data/gaps.json     画面用
  web/data/gaps_operators.csv, web/data/gaps_cities.csv   オープンデータとして配る用
使い方: python tools/gaps.py
"""

import csv
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opnames import feed_names, norm  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web" / "data"
KSJ = ROOT / "data" / "ksj"
# 地域カルテと同じ週（tools/karte.mjs の KARTE_WEEK）
_w = __import__("datetime").datetime.strptime(__import__("os").environ.get("KARTE_WEEK", "20261207"), "%Y%m%d")
WEEK0, WEEK1 = _w.strftime("%Y%m%d"), (_w + __import__("datetime").timedelta(days=4)).strftime("%Y%m%d")
BUS_M, RAIL_M = 200, 400
TYPES = {"1": "民間の路線バス", "2": "公営バス", "3": "コミュニティバス", "5": "その他"}


def km(a, b):
    k = math.pi / 180
    return math.hypot((b[1] - a[1]) * k * math.cos((a[0] + b[0]) / 2 * k), (b[0] - a[0]) * k) * 6371


class Grid:
    def __init__(self, pts, cell=0.01):
        self.cell, self.g = cell, defaultdict(list)
        for p in pts:
            self.g[(math.floor(p[0] / cell), math.floor(p[1] / cell))].append(p)

    def has_near(self, p, m, ops=()):
        """p の m 以内に停留所があるか。ops（正規化した事業者名）があれば、同じ事業者の時刻表の停留所に限る"""
        gy, gx = math.floor(p[0] / self.cell), math.floor(p[1] / self.cell)
        r = 1 if m <= 500 else 2
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                for q in self.g.get((gy + dy, gx + dx), ()):
                    if km(p, q) * 1000 > m:
                        continue
                    if not ops or any(o in n or n in o for o in ops for n in q[2]):
                        return True
        return False


def mesh_code(lat, lon):
    """2分の1地域メッシュ（9桁）"""
    p, a = divmod(lat * 1.5, 1)
    u, f = divmod(lon - 100, 1)
    q, b = divmod(a * 8, 1)
    v, g = divmod(f * 8, 1)
    r, c = divmod(b * 10, 1)
    w, h = divmod(g * 10, 1)
    s = 1 + (1 if h >= 0.5 else 0) + (2 if c >= 0.5 else 0)
    return f"{int(p):02d}{int(u):02d}{int(q)}{int(v)}{int(r)}{int(w)}{s}"


def main():
    index = json.loads((WEB / "index.json").read_text(encoding="utf-8"))["feeds"]
    valid = [f for f in index if f["last"] and f["last"] >= WEEK0 and f["first"] <= WEEK1]
    names = feed_names()
    stops = []
    for f in valid:
        d = json.loads((WEB / "feeds" / f"{f['id']}.json").read_text(encoding="utf-8"))
        stops += [(s["lat"], s["lon"], names.get(f["id"], set())) for s in d["stops"]]
    grid = Grid(stops)
    print(f"GTFSの停留所 {len(stops)}（判定週に有効な {len(valid)} 事業者）")

    # メッシュ→市区町村、市区町村名
    mesh_city = {}
    for f in (KSJ / "mesh").glob("*.csv"):
        with f.open(encoding="utf-8") as fh:
            next(fh)
            for line in fh:
                m, codes = line.split(",")[:2]
                mesh_city[m] = codes.split("_")[0]
    karte = json.loads((WEB / "karte" / "index.json").read_text(encoding="utf-8"))["cities"]
    cities = {c["code"]: c for c in karte}

    def city_of(lat, lon):
        c = mesh_city.get(mesh_code(lat, lon))
        if c:
            return c
        for dy in (-1, 0, 1):  # 人の住まないメッシュなら隣を見る
            for dx in (-1, 0, 1):
                c = mesh_city.get(mesh_code(lat + dy / 240, lon + dx / 160))
                if c:
                    return c
        return ""

    missing_pts = []  # 時刻表データのない国のバス停・駅（緯度, 経度, 事業者名）
    ops = defaultdict(lambda: {"stops": 0, "missing": 0, "type": set(), "cities": defaultdict(int)})
    cty = defaultdict(lambda: {"bus": 0, "busMissing": 0, "rail": 0, "railMissing": 0, "ops": defaultdict(int), "lines": set()})
    with (KSJ / "busstops_detail.tsv").open(encoding="utf-8") as fh:
        next(fh)
        for line in fh:
            lat, lon, name, op, typ = line.rstrip("\n").split("\t")
            p = (float(lat), float(lon))
            opn = [n for n in (norm(x) for x in op.split("・")) if len(n) >= 2]
            miss = not grid.has_near(p, BUS_M, opn)
            code = city_of(*p)
            for o in [x for x in op.split("・") if x] or ["（事業者名なし）"]:
                ops[o]["stops"] += 1
                ops[o]["type"].update(typ.split("/"))
                if miss:
                    ops[o]["missing"] += 1
                    ops[o]["cities"][code] += 1
                    missing_pts.append((p[0], p[1], o))
            cty[code]["bus"] += 1
            if miss:
                cty[code]["busMissing"] += 1
                for o in [x for x in op.split("・") if x]:
                    cty[code]["ops"][o] += 1
    rail_ops = defaultdict(lambda: {"stops": 0, "missing": 0})
    with (KSJ / "stations.csv").open(encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            p = (float(row["lat"]), float(row["lon"]))
            code = city_of(*p)
            cty[code]["rail"] += 1
            if not grid.has_near(p, RAIL_M, [norm(row["operator"])]):
                cty[code]["railMissing"] += 1
                cty[code]["lines"].add(f'{row["operator"]} {row["line"]}')
                missing_pts.append((p[0], p[1], row["operator"]))
                rail_ops[row["operator"]]["stops"] += 0  # 一覧に載せるため
                rail_ops[row["operator"]]["missing"] += 1

    # 「判定できない」区画ごとに、歩ける範囲（地域カルテと同じ 800m÷1.3）で時刻表データのない停留所・駅の事業者を調べる。
    # その事業者だけが足りない区画の75歳以上は、その事業者の時刻表データが出れば判定できるようになる
    WALK_KM = 0.8 / 1.3
    cell = defaultdict(list)
    for lat, lon, o in missing_pts:
        cell[(int(lat * 100), int(lon * 100))].append((lat, lon, o))
    only = defaultdict(float)   # その事業者だけが足りない
    part = defaultdict(float)   # ほかの事業者と一緒に足りない
    for fp in (WEB / "karte").glob("[0-9]*.json"):
        for m in json.loads(fp.read_text(encoding="utf-8"))["meshes"]:
            if m[4] != "unknown":
                continue
            lat, lon, pop = m[1], m[2], m[3]
            found = set()
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    for plat, plon, o in cell.get((int(lat * 100) + dy, int(lon * 100) + dx), ()):
                        if km((lat, lon), (plat, plon)) <= WALK_KM:
                            found.add(o)
            if len(found) == 1:
                only[next(iter(found))] += pop
            for o in found:
                part[o] += pop

    # 通学（まなびの運賃）：「判定できない」15〜19歳の区画について同じことを調べる。歩ける範囲は推計と同じ 1200m÷1.3
    WALK15 = 1.2 / 1.3
    only15 = defaultdict(float)
    part15 = defaultdict(float)
    for fp in (WEB / "commute").glob("[0-9]*.json"):
        for m in json.loads(fp.read_text(encoding="utf-8"))["meshes"]:
            if m[4] != "unknown":
                continue
            lat, lon, pop = m[1], m[2], m[3]
            found = set()
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    for plat, plon, o in cell.get((int(lat * 100) + dy, int(lon * 100) + dx), ()):
                        if km((lat, lon), (plat, plon)) <= WALK15:
                            found.add(o)
            if len(found) == 1:
                only15[next(iter(found))] += pop
            for o in found:
                part15[o] += pop

    # 市区町村：判定できない75歳以上と、抜けている事業者
    city_rows = []
    for code, c in cities.items():
        g = cty.get(code)
        if not g or not c["pref"]:
            continue
        unknown = c["sum"]["all"].get("unknown", 0)
        city_rows.append({
            "code": code, "pref": c["pref"], "name": c["name"], "pop75": c["pop75"], "unknown75": round(unknown),
            "bus": g["bus"], "busMissing": g["busMissing"], "rail": g["rail"], "railMissing": g["railMissing"],
            "ops": [o for o, _ in sorted(g["ops"].items(), key=lambda x: -x[1])[:5]],
            "lines": sorted(g["lines"])[:5],
        })
    city_rows.sort(key=lambda r: -r["unknown75"])

    op_rows = []
    for o, v in ops.items():
        if not v["missing"]:
            continue
        top = sorted(v["cities"].items(), key=lambda x: -x[1])[:3]
        op_rows.append({
            "operator": o, "type": "・".join(TYPES.get(t, t) for t in sorted(v["type"]) if t),
            "stops": v["stops"], "missing": v["missing"], "share": round(v["missing"] / v["stops"] * 100),
            "cities": [f'{cities[c]["pref"]}{cities[c]["name"]}' for c, _ in top if c in cities and cities[c]["pref"]],
            "unknown75": round(sum(cities[c]["sum"]["all"].get("unknown", 0) for c in v["cities"] if c in cities)),
            "gain75": round(only.get(o, 0)), "near75": round(part.get(o, 0)),
            "gain15": round(only15.get(o, 0)), "near15": round(part15.get(o, 0)),
        })
    for o, v in rail_ops.items():
        op_rows.append({"operator": o, "type": "鉄道", "stops": 0, "missing": v["missing"], "share": None, "cities": [],
                        "unknown75": 0, "gain75": round(only.get(o, 0)), "near75": round(part.get(o, 0)),
                        "gain15": round(only15.get(o, 0)), "near15": round(part15.get(o, 0)), "rail": True})
    # 並びは通学（15〜19歳）で判定できるようになる人の多い順
    op_rows.sort(key=lambda r: (-r["gain15"], -r["near15"], -r["missing"]))

    tot_bus = sum(v["bus"] for v in cty.values())
    tot_miss = sum(v["busMissing"] for v in cty.values())
    tot_rail = sum(v["rail"] for v in cty.values())
    tot_rmiss = sum(v["railMissing"] for v in cty.values())
    summary = {"busStops": tot_bus, "busMissing": tot_miss, "stations": tot_rail, "stationsMissing": tot_rmiss,
               "gtfsFeeds": len(valid), "week": [WEEK0, WEEK1], "busM": BUS_M, "railM": RAIL_M}
    (WEB / "gaps.json").write_text(json.dumps({"summary": summary, "operators": op_rows, "cities": city_rows},
                                              ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    with (WEB / "gaps_operators.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["事業者", "種別", "国のバス停数", "時刻表データのないバス停・駅の数", "割合(%)", "おもな市区町村",
                    "この事業者の時刻表データだけがないため判定できない75歳以上(人)", "歩ける範囲にこの事業者の時刻表データのない停留所・駅がある、判定できない75歳以上(人)"])
        for r in op_rows:
            w.writerow([r["operator"], r["type"], r["stops"] or "", r["missing"], "" if r["share"] is None else r["share"], "・".join(r["cities"]), r["gain75"], r["near75"]])
    with (WEB / "gaps_cities.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["市区町村コード", "都道府県", "市区町村", "75歳以上(人)", "判定できない75歳以上(人)", "国のバス停数", "GTFSのないバス停数", "駅数", "時刻表のない駅数", "抜けているおもな事業者", "時刻表のないおもな路線"])
        for r in city_rows:
            w.writerow([r["code"], r["pref"], r["name"], r["pop75"], r["unknown75"], r["bus"], r["busMissing"], r["rail"], r["railMissing"], "・".join(r["ops"]), "・".join(r["lines"])])
    print(f"バス停 {tot_bus} のうちGTFSなし {tot_miss}（{tot_miss / tot_bus * 100:.0f}%）、駅 {tot_rail} のうち {tot_rmiss}")
    print("事業者", len(op_rows), "市区町村", len(city_rows))


if __name__ == "__main__":
    main()
