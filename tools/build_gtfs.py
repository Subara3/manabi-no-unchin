"""GTFS フォルダをブラウザ用の JSON 1 ファイルに変換する。

使い方（1件だけ）: python tools/build_gtfs.py data/gtfs/nemuro web/data/nemuro.json "根室交通"
全件は tools/build_all.py から build() を呼ぶ。
"""

import csv
import datetime as dt
import json
import math
import sys
from pathlib import Path

TRANSFER_RADIUS_M = 300  # 乗り換えで歩いてよい停留所間の距離


def read(folder: Path, name: str):
    p = folder / f"{name}.txt"
    if not p.exists():
        return []
    raw = p.read_bytes()
    for enc in ("utf-8-sig", "cp932"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = raw.decode("utf-8", errors="replace")
    rows = list(csv.DictReader(text.splitlines()))
    # 列名の前後の空白を取る
    return [{(k or "").strip(): (v or "").strip() for k, v in r.items()} for r in rows]


def hms(s: str):
    s = (s or "").strip()
    if not s:
        return None
    h, m, sec = (int(x) for x in s.split(":"))
    return h * 3600 + m * 60 + sec


def dist_m(a, b):
    lat1, lon1 = a
    lat2, lon2 = b
    k = math.pi / 180
    x = (lon2 - lon1) * k * math.cos((lat1 + lat2) / 2 * k)
    y = (lat2 - lat1) * k
    return math.hypot(x, y) * 6371000


def service_dates(folder: Path):
    """service_id -> 運行日(YYYYMMDD) の集合"""
    days = {}
    for r in read(folder, "calendar"):
        try:
            s = dt.datetime.strptime(r["start_date"], "%Y%m%d").date()
            e = dt.datetime.strptime(r["end_date"], "%Y%m%d").date()
        except (KeyError, ValueError):
            continue
        flags = [r.get(k) == "1" for k in
                 ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
        d = s
        out = days.setdefault(r["service_id"], set())
        while d <= e:
            if flags[d.weekday()]:
                out.add(d.strftime("%Y%m%d"))
            d += dt.timedelta(days=1)
    for r in read(folder, "calendar_dates"):
        out = days.setdefault(r["service_id"], set())
        if r.get("exception_type") == "1":
            out.add(r["date"])
        else:
            out.discard(r.get("date"))
    return days


def interpolate(seq):
    """時刻が空欄の停車を、前後の時刻から停車順で按分して埋める"""
    known = [i for i, s in enumerate(seq) if s[2] is not None]
    if not known:
        return None
    for a, b in zip(known, known[1:]):
        ta, tb = seq[a][3], seq[b][2]
        for i in range(a + 1, b):
            t = round(ta + (tb - ta) * (i - a) / (b - a))
            seq[i] = (seq[i][0], seq[i][1], t, t, seq[i][4], seq[i][5])
    first, last = known[0], known[-1]
    return seq[first:last + 1]


def build(folder: Path, label: str) -> dict:
    stops_raw = [s for s in read(folder, "stops")
                 if s.get("location_type", "0") in ("", "0") and s.get("stop_lat") and s.get("stop_lon")]
    stop_index = {s["stop_id"]: i for i, s in enumerate(stops_raw)}
    stops = [{
        "id": s["stop_id"],
        "name": s.get("stop_name", ""),
        "lat": round(float(s["stop_lat"]), 6),
        "lon": round(float(s["stop_lon"]), 6),
        "zone": s.get("zone_id") or s["stop_id"],
    } for s in stops_raw]

    routes = {r["route_id"]: (r.get("route_long_name") or r.get("route_short_name") or r["route_id"])
              for r in read(folder, "routes")}

    sdays = service_dates(folder)
    services = sorted(sdays)
    service_index = {s: i for i, s in enumerate(services)}

    trips_raw = read(folder, "trips")
    trip_index = {t["trip_id"]: i for i, t in enumerate(trips_raw)}
    trips = [{
        "route": t.get("route_id", ""),
        "headsign": t.get("trip_headsign", ""),
        "service": service_index.get(t.get("service_id"), -1),
    } for t in trips_raw]

    by_trip = {}
    for st in read(folder, "stop_times"):
        if st.get("trip_id") not in trip_index or st.get("stop_id") not in stop_index:
            continue
        a, d = hms(st.get("arrival_time")), hms(st.get("departure_time"))
        a = a if a is not None else d
        d = d if d is not None else a
        by_trip.setdefault(st["trip_id"], []).append((
            int(float(st["stop_sequence"])), stop_index[st["stop_id"]], a, d,
            st.get("pickup_type") or "0", st.get("drop_off_type") or "0",
        ))

    conns = []
    for tid, seq in by_trip.items():
        seq.sort()
        seq = interpolate(seq)
        if not seq or len(seq) < 2:
            continue
        ti = trip_index[tid]
        trips[ti]["stops"] = [s[1] for s in seq]
        trips[ti]["times"] = [s[3] for s in seq]
        for a, b in zip(seq, seq[1:]):
            conns.append([a[1], b[1], a[3], b[2], ti,
                          1 if a[4] != "1" else 0,
                          1 if b[5] != "1" else 0])
    conns.sort(key=lambda c: (c[2], c[3]))

    # 停留所間の徒歩乗り換え（格子に分けて近いものだけ比べる）
    cell = 0.005
    grid = {}
    for i, s in enumerate(stops):
        grid.setdefault((int(s["lat"] / cell), int(s["lon"] / cell)), []).append(i)
    foot = [[] for _ in stops]
    for i, a in enumerate(stops):
        gy, gx = int(a["lat"] / cell), int(a["lon"] / cell)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in grid.get((gy + dy, gx + dx), []):
                    if j <= i:
                        continue
                    b = stops[j]
                    d = dist_m((a["lat"], a["lon"]), (b["lat"], b["lon"]))
                    if d <= TRANSFER_RADIUS_M:
                        foot[i].append([j, round(d)])
                        foot[j].append([i, round(d)])

    # 運賃: "route|乗車zone|降車zone" -> 円。route が空なら全路線共通、zone が空なら区間に関係なし
    price = {}
    for fa in read(folder, "fare_attributes"):
        try:
            price.setdefault(fa["fare_id"], int(float(fa["price"])))
        except (KeyError, ValueError):
            pass
    fares = {}
    for fr in read(folder, "fare_rules"):
        if fr.get("fare_id") in price:
            key = f'{fr.get("route_id", "")}|{fr.get("origin_id", "")}|{fr.get("destination_id", "")}'
            fares.setdefault(key, price[fr["fare_id"]])
    # ダイヤ改正で路線の番号だけ変わり、新しい番号に運賃の規則が付いていないことがある（三重交通桑名の 3_110_20261214 など）。
    # 同じ名前の路線で規則のある番号が1つだけなら、その規則を新しい番号にも当てる（停留所のゾーンが同じものだけ引ける）
    copied = {}
    has_rule = {k.split("|", 1)[0] for k in fares}
    by_name = {}
    for rid, nm in routes.items():
        by_name.setdefault(nm, []).append(rid)
    for nm, rids in by_name.items():
        src = [r for r in rids if r in has_rule]
        if len(src) != 1:
            continue
        for r in rids:
            if r not in has_rule:
                for k, v in list(fares.items()):
                    if k.split("|", 1)[0] == src[0]:
                        fares.setdefault(r + k[len(src[0]):], v)
                copied[r] = src[0]
    default_fare = None
    # 路線も乗車・降車のゾーンも空の規則は「全線均一」（コミュニティバスに多い）。区間の鍵では引けないので均一運賃として持つ
    if "||" in fares:
        default_fare = fares.pop("||")
    if default_fare is None and not fares and len(set(price.values())) == 1:
        default_fare = next(iter(price.values()))  # 全線均一

    used = [t for t in trips if "stops" in t]
    return {
        "label": label,
        "built": dt.date.today().isoformat(),
        "stops": stops,
        "routes": routes,
        "services": [{"id": s, "dates": sorted(sdays[s])} for s in services],
        "trips": trips,
        "conns": conns,
        "foot": foot,
        "fares": fares,
        "defaultFare": default_fare,
        **({"fareCopied": copied} if copied else {}),
        "stats": {"stops": len(stops), "trips": len(used), "conns": len(conns)},
    }


def add_official_fares(out: dict, feed_id: str):
    """時刻表に運賃が入っていない事業者の、公式の運賃表から作った停留所の組ごとの運賃（data/fares/bus/*.json の pairs）を足す"""
    for f in (Path(__file__).resolve().parent.parent / "data" / "fares" / "bus").glob("*.json"):
        d = json.loads(f.read_text(encoding="utf-8"))
        ids = [d["feed"]] if d.get("feed") else d.get("feeds", [])
        # 大きくて分けた事業者（…__1, …__2）は、分ける前の名前でも当てる
        if not any(x == feed_id or x.startswith(feed_id + "__") for x in ids):
            continue
        if d.get("flat") is not None and not out["fares"] and out.get("defaultFare") is None:
            out["defaultFare"] = d["flat"]   # 公式の案内にある均一運賃
        zone = {s["id"]: s["zone"] for s in out["stops"]}
        for rid, a, b, fare in d.get("route_pairs", []) + d.get("route_pairs_between", []):   # 路線ごとの運賃表（停留所のゾーンで持つ。表にない途中の停留所は fares_between.py が決まりから確実な組だけ足す）
            out["fares"].setdefault(f"{rid}|{a}|{b}", fare)
        for a, b, fare in d.get("pairs", []):
            if a in zone and b in zone:
                out["fares"].setdefault(f"|{zone[a]}|{zone[b]}", fare)
                out["fares"].setdefault(f"|{zone[b]}|{zone[a]}", fare)


def main(src: str, dst: str, label: str):
    out = build(Path(src), label)
    add_official_fares(out, Path(dst).stem)
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    Path(dst).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{label}: {out['stats']} fares={len(out['fares'])} -> {dst}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
