"""事業者名の突き合わせ（国土数値情報のバス停・駅の事業者名 ⇔ GTFSの事業者名）"""

import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JR = {"北海道旅客鉄道": "JR北海道", "東日本旅客鉄道": "JR東日本", "東海旅客鉄道": "JR東海",
      "西日本旅客鉄道": "JR西日本", "四国旅客鉄道": "JR四国", "九州旅客鉄道": "JR九州"}
DROP = re.compile(r"[（(](株|有|一社|一財|公財|社福|NPO|特非)[)）]|株式会社|有限会社|合同会社|一般社団法人|一般財団法人|"
                  r"公益財団法人|特定非営利活動法人|社会福祉法人|[\s　・･]")


def norm(name):
    s = DROP.sub("", name or "")
    for k, v in JR.items():
        s = s.replace(k, v)
    s = s.replace("ＪＲ", "JR").replace("ジェイアール", "JR").replace("電気鉄道", "電鉄")
    return s


def feed_names():
    """feed id → 正規化した名前の集合（リポジトリの組織名・フィード名・agency_name）"""
    out = {}
    for f in json.loads((ROOT / "web" / "data" / "index.json").read_text(encoding="utf-8"))["feeds"]:
        names = {f.get("org", ""), f.get("name", "")}
        base = re.sub(r"__\d+$", "", f["id"])  # 地域ごとに分けたものは元の事業者の agency.txt を見る
        ag = next((d / base / "agency.txt" for d in (ROOT / "data" / "gtfs" / "repo", ROOT / "data" / "gtfs" / "odpt")
                   if (d / base / "agency.txt").exists()), None)
        if ag:
            with ag.open(encoding="utf-8-sig", errors="replace") as fh:
                names |= {r.get("agency_name", "") for r in csv.DictReader(fh)}
        out[f["id"]] = {n for n in (norm(x) for x in names) if len(n) >= 2}
    return out


def matches(op, names):
    """国のデータの事業者名 op（「・」区切り可）のどれかが、GTFS側の名前に含まれるか含むか"""
    for o in (norm(x) for x in op.split("・")):
        if len(o) < 2:
            continue
        if any(o in n or n in o for n in names):
            return True
    return False


def main():
    """答え合わせ用に、正規化した事業者名つきのファイルを作る（karte.mjs が読む）
    data/ksj/busstops_ops.csv  lat,lon,ops   data/ksj/stations_ops.csv  lat,lon,ops   data/feed_names.json
    ops は正規化した事業者名を | でつないだもの（空なら位置だけで答え合わせする）"""
    ksj = ROOT / "data" / "ksj"
    with (ksj / "busstops_detail.tsv").open(encoding="utf-8") as fh, (ksj / "busstops_ops.csv").open("w", encoding="utf-8", newline="") as out:
        next(fh)
        out.write("lat,lon,ops\n")
        for line in fh:
            lat, lon, _name, op, _typ = line.rstrip("\n").split("\t")
            ops = "|".join(n for n in (norm(x) for x in op.split("・")) if len(n) >= 2)
            out.write(f"{lat},{lon},{ops}\n")
    with (ksj / "stations.csv").open(encoding="utf-8") as fh, (ksj / "stations_ops.csv").open("w", encoding="utf-8", newline="") as out:
        out.write("lat,lon,ops\n")
        for r in csv.DictReader(fh):
            out.write(f"{r['lat']},{r['lon']},{norm(r['operator'])}\n")
    (ROOT / "data" / "feed_names.json").write_text(json.dumps({k: sorted(v) for k, v in feed_names().items()}, ensure_ascii=False), encoding="utf-8")
    print("ok")


if __name__ == "__main__":
    main()
