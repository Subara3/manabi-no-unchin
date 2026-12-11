"""大字・町丁目レベル位置参照情報（国土交通省、令和7年度＝19.0b）から、市区町村ごとの町名と代表点の一覧を作る。

元：data/isj/<都道府県コード>000-19.0b.zip（https://nlftp.mlit.go.jp/isj/dls/data/19.0b/ から取得。位置参照情報利用約款に同意して利用）
先：web/data/towns/<市区町村コード>.json  [[町名, 緯度, 経度], ...]（大字町丁目コード順）
トップの「任意の場所で試す」で町名を選ぶのに使う。
使い方：python -I tools/make_towns.py
"""
import csv, io, json, os, zipfile, glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'isj')
OUT = os.path.join(ROOT, 'web', 'data', 'towns')


def main():
    os.makedirs(OUT, exist_ok=True)
    towns = {}
    for z in sorted(glob.glob(os.path.join(SRC, '*-19.0b.zip'))):
        with zipfile.ZipFile(z) as f:
            name = next(n for n in f.namelist() if n.endswith('.csv'))
            text = f.read(name).decode('cp932')
        for r in csv.DictReader(io.StringIO(text)):
            towns.setdefault(r['市区町村コード'], []).append(
                (r['大字町丁目コード'], r['大字町丁目名'], round(float(r['緯度']), 5), round(float(r['経度']), 5)))
    for code, rows in towns.items():
        rows.sort()
        with open(os.path.join(OUT, f'{code}.json'), 'w', encoding='utf-8') as f:
            json.dump([[n, la, lo] for _, n, la, lo in rows], f, ensure_ascii=False, separators=(',', ':'))
    # 推計のデータにあって位置参照情報にコードがない区域（浜松市の2024年の再編前の7区、福島県浜通りの一部をまとめた 07999）は、
    # 同じ県の町名を、代表点にいちばん近い推計の区画（500m四方）の区域に割り振る（1km以内のものだけ）
    cities = json.load(open(os.path.join(ROOT, 'web', 'data', 'commute', 'index.json'), encoding='utf-8'))['cities']
    have = {c['code'] for c in cities}
    missing = [c['code'] for c in cities if c['code'] not in towns]
    meshes = {}
    def pts(code):
        if code not in meshes:
            d = json.load(open(os.path.join(ROOT, 'web', 'data', 'commute', f'{code}.json'), encoding='utf-8'))
            meshes[code] = [(m[1], m[2]) for m in d['meshes']]
        return meshes[code]
    def near(code, la, lo):
        return min((((a - la) * 111) ** 2 + ((b - lo) * 91) ** 2 for a, b in pts(code)), default=1e9) ** .5
    extra = {c: [] for c in missing}
    for code, rows in towns.items():
        if not any(m[:2] == code[:2] for m in missing):
            continue
        cands = [m for m in missing if m[:2] == code[:2]] + ([code] if code in have else [])
        for t in rows:
            best = min(cands, key=lambda c: near(c, t[2], t[3]))
            if best in extra and near(best, t[2], t[3]) <= 1.0:
                extra[best].append(t)
    for code, rows in extra.items():
        rows.sort()
        with open(os.path.join(OUT, f'{code}.json'), 'w', encoding='utf-8') as f:
            json.dump([[n, la, lo] for _, n, la, lo in rows], f, ensure_ascii=False, separators=(',', ':'))
        print('割り振り', code, len(rows))
    print(len(towns), '市区町村', sum(len(v) for v in towns.values()), '町名')


main()
