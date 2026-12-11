"""data/gtfs/repo/ の全フィードを変換して、web/data/feeds/<ID>.json と web/data/index.json を作る。

使い方: python tools/build_all.py            （全部）
        python tools/build_all.py ID ID …    （指定したフィードだけ組み立て直し、index.json の該当の行だけ差し替える）
"""

import datetime as dt
import json
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_gtfs import add_official_fares, build  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT / "data" / "gtfs" / "repo"
ODPT = ROOT / "data" / "gtfs" / "odpt"
SPLIT_BYTES = 20_000_000
OUT = ROOT / "web" / "data" / "feeds"
INDEX = ROOT / "web" / "data" / "index.json"


CHUNK_IF_OVER = 20_000_000
CHUNK_TARGET = 10_000_000


def entry(c, fid, data, has_fare, text, suffix):
    used = {i for t in data["trips"] if "stops" in t for i in t["stops"]}
    pts = [data["stops"][i] for i in used] or data["stops"]
    lats = [s["lat"] for s in pts]
    lons = [s["lon"] for s in pts]
    dates = sorted(d for s in data["services"] for d in s["dates"])
    return {
        "id": fid, "org": c["org"], "name": c["name"] + suffix, "pref": c["pref"],
        "license": c["license"], "licenseUrl": c["licenseUrl"], "page": c["page"],
        "bbox": [min(lats), min(lons), max(lats), max(lons)],
        "first": dates[0] if dates else None, "last": dates[-1] if dates else None,
        "stats": data["stats"], "hasFare": has_fare,
        "bytes": len(text.encode("utf-8")),
        "credit": c.get("credit") or c["org"], "source": c.get("source", "GTFSデータリポジトリ"),
        **({"ru": True} if c.get("ru") else {}),  # GTFS-RUライセンス：時刻の案内には使わない
        **({"basic": True} if c.get("basic") else {}),  # ODPT基本ライセンス：時刻表のファイルは配らない
    }


def split_by_area(data, nbytes):
    """路線ごとの中心で東西に並べ、便の区間数がほぼ同じになるように分ける。
    便の番号（trip の位置）は変えず、ほかの部分に入る便は中身を空にする"""
    n = -(-nbytes // CHUNK_TARGET)
    by_route = {}
    for ti, t in enumerate(data["trips"]):
        if "stops" in t:
            by_route.setdefault(t["route"], []).append(ti)
    cnt = {}
    for cn in data["conns"]:
        cnt[cn[4]] = cnt.get(cn[4], 0) + 1
    info = []
    for r, tis in by_route.items():
        st = data["trips"][tis[0]]["stops"]
        lon = sum(data["stops"][i]["lon"] for i in st) / len(st)
        info.append((lon, r, sum(cnt.get(t, 0) for t in tis)))
    info.sort()
    total = sum(x[2] for x in info)
    groups, cur, acc = [], set(), 0
    for lon, r, k in info:
        cur.add(r)
        acc += k
        if acc >= total / n * (len(groups) + 1) and len(groups) < n - 1:
            groups.append(cur)
            cur = set()
    groups.append(cur)
    for g in groups:
        if not g:
            continue
        keep = {ti for r in g for ti in by_route[r]}
        trips = [t if i in keep else {"route": "", "service": -1} for i, t in enumerate(data["trips"])]
        conns = [cn for cn in data["conns"] if cn[4] in keep]
        fares = {k: v for k, v in data["fares"].items() if k.split("|", 1)[0] in g or not k.split("|", 1)[0]}
        part = dict(data, trips=trips, conns=conns, fares=fares, routes={r: data["routes"].get(r, r) for r in g})
        part["stats"] = {"stops": len(data["stops"]), "trips": len(keep), "conns": len(conns)}
        yield part


def main(only=None):
    OUT.mkdir(parents=True, exist_ok=True)
    catalog = [dict(c, dir=REPO) for c in json.loads((REPO / "catalog.json").read_text(encoding="utf-8"))]
    if (ODPT / "catalog.json").exists():
        catalog += [dict(c, dir=ODPT) for c in json.loads((ODPT / "catalog.json").read_text(encoding="utf-8"))]
    if only:
        catalog = [c for c in catalog if c["id"] in only]
    index, failed = [], []
    for c in catalog:
        if "error" in c:
            failed.append((c["id"], c["error"]))
            continue
        try:
            data = build(c["dir"] / c["id"], f'{c["org"]} {c["name"]}')
        except Exception as e:  # noqa: BLE001
            failed.append((c["id"], f"{type(e).__name__}: {e}"))
            traceback.print_exc(limit=1)
            continue
        add_official_fares(data, c["id"])   # 時刻表に運賃のない事業者の公式の運賃（data/fares/bus）
        if not data["conns"]:
            failed.append((c["id"], "便がない"))
            continue
        has_fare = bool(data["fares"]) or data["defaultFare"] is not None
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        if len(text.encode("utf-8")) > CHUNK_IF_OVER:
            # 大きすぎる事業者は、路線を地域ごとにまとめて分ける（読み込むのは近くの分だけ）
            for k, part in enumerate(split_by_area(data, len(text.encode("utf-8")))):
                pid = f'{c["id"]}__{k + 1}'
                ptext = json.dumps(part, ensure_ascii=False, separators=(",", ":"))
                (OUT / f"{pid}.json").write_text(ptext, encoding="utf-8")
                index.append(entry(c, pid, part, has_fare, ptext, f'（{k + 1}）'))
            continue
        if len(text.encode("utf-8")) > SPLIT_BYTES:
            # Cloudflare Pages は1ファイル25MBまで。運賃表を別ファイルに分ける
            fares = data.pop("fares")
            data["faresFile"] = f'{c["id"]}.fares.json'
            (OUT / data["faresFile"]).write_text(json.dumps(fares, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        (OUT / f'{c["id"]}.json').write_text(text, encoding="utf-8")
        index.append(entry(c, c["id"], data, has_fare, text, ""))
    if only:
        # 指定したものだけ：index.json の該当の行を差し替える（ほかのファイルは消さない）
        old = json.loads(INDEX.read_text(encoding="utf-8"))
        base = lambda i: i.split("__")[0] + "__" + i.split("__")[1]
        old["feeds"] = [x for x in old["feeds"] if base(x["id"]) not in only] + index
        old["built"] = dt.date.today().isoformat()
        INDEX.write_text(json.dumps(old, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"変換 {len(index)} 件 / 失敗 {len(failed)} 件", failed)
        return
    # 前回の変換で書き出し、今回は使わなくなったファイルを消す
    keep = {f'{x["id"]}.json' for x in index} | {f'{x["id"]}.fares.json' for x in index}
    for f in OUT.glob("*.json"):
        if f.name not in keep:
            f.unlink()
    INDEX.write_text(json.dumps({
        "built": dt.date.today().isoformat(),
        "source": "GTFSデータリポジトリ（https://gtfs-data.jp/）、公共交通オープンデータセンター（https://www.odpt.org/）",
        "feeds": index,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"変換 {len(index)} 件 / 失敗 {len(failed)} 件")
    for fid, why in failed:
        print(f"  失敗 {fid}: {why}")
    big = sorted(index, key=lambda x: -x["bytes"])[:5]
    print("大きいもの:", [(b["id"], round(b["bytes"] / 1e6, 1)) for b in big])


if __name__ == "__main__":
    main(set(sys.argv[1:]) or None)
