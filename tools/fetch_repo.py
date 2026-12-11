"""GTFSデータリポジトリ（gtfs-data.jp）の公開フィードをまとめて取得する。

- 一覧API https://api.gtfs-data.jp/v2/files から全フィードを取り、data/gtfs/repo/<組織>__<フィード>/ に展開する
- file_uid が前回と同じなら取得しない（data/gtfs/repo/catalog.json に記録）

使い方: python tools/fetch_repo.py [都道府県コード ...]
"""

import gzip
import io
import json
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "gtfs" / "repo"
API = "https://api.gtfs-data.jp/v2/files"
UA = "Mozilla/5.0 (gtfs-fetch)"


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read()
    if body[:2] == b"\x1f\x8b":  # 頼んでいなくても gzip で返ってくることがある
        body = gzip.decompress(body)
    return body


def main(prefs):
    OUT.mkdir(parents=True, exist_ok=True)
    cat_path = OUT / "catalog.json"
    old = {}
    if cat_path.exists():
        old = {c["id"]: c for c in json.loads(cat_path.read_text(encoding="utf-8"))}
    files = json.loads(get(API).decode("utf-8"))["body"]
    catalog = []
    if prefs:
        # 県の番号は "08" でも "8" でもよい。指定した県以外は、前回の記録をそのまま残す（一覧を消さないため）
        want = {str(int(p)) for p in prefs}
        files = [f for f in files if str(int(f["feed_pref_id"])) in want]
        catalog = [c for c in old.values() if str(int(c["pref"])) not in want]
    for i, f in enumerate(files, 1):
        fid = f"{f['organization_id']}__{f['feed_id']}"
        entry = {
            "id": fid,
            "org": f["organization_name"],
            "name": f["feed_name"],
            "pref": f["feed_pref_id"],
            "license": f["feed_license_id"],
            "licenseUrl": f["feed_license_url"],
            "page": f["feed_page_url"],
            "from": f["file_from_date"],
            "to": f["file_to_date"],
            "uid": f["file_uid"],
            "url": f["file_url"],
        }
        dest = OUT / fid
        if fid in old and old[fid].get("uid") == entry["uid"] and (dest / "stops.txt").exists():
            catalog.append(entry)
            continue
        try:
            z = zipfile.ZipFile(io.BytesIO(get(f["file_url"])))
            dest.mkdir(parents=True, exist_ok=True)
            for n in z.namelist():
                base = n.replace("\\", "/").split("/")[-1]
                if base.endswith(".txt"):
                    (dest / base).write_bytes(z.read(n))
            catalog.append(entry)
            print(f"[{i}/{len(files)}] {fid}")
        except Exception as e:  # noqa: BLE001
            entry["error"] = str(e)
            catalog.append(entry)
            print(f"[{i}/{len(files)}] 失敗 {fid}: {e}")
        time.sleep(0.3)
    cat_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(catalog)} 件（失敗 {sum(1 for c in catalog if 'error' in c)} 件）")


if __name__ == "__main__":
    main(sys.argv[1:])
