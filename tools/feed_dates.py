"""時刻表データの一覧（web/data/index.json）に、各データを取得した日（fetched）を入れる。
取得した日は、取り込んだ GTFS のファイル（data/gtfs/<置き場>/<id>/agency.txt など）の更新日時。
公共交通オープンデータセンターの開発者ガイドライン（データの取得日時を利用者が見やすい画面に出す）のため。
使い方: python -I tools/feed_dates.py"""
import datetime as dt, glob, json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, 'web', 'data', 'index.json')
d = json.load(open(P, encoding='utf-8'))
miss = []
for f in d['feeds']:
    base = '__'.join(f['id'].split('__')[:2])
    hits = [p for p in glob.glob(os.path.join(ROOT, 'data', 'gtfs', '*', base)) if os.path.isdir(p)] or \
           [p for p in glob.glob(os.path.join(ROOT, 'data', 'gtfs', base)) if os.path.isdir(p)]
    files = [x for h in hits for x in glob.glob(os.path.join(h, '*.txt'))]
    if files:
        f['fetched'] = dt.date.fromtimestamp(min(os.path.getmtime(x) for x in files)).isoformat()
    else:
        miss.append(f['id'])
json.dump(d, open(P, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('取得日を入れた', len(d['feeds']) - len(miss), '／見つからない', len(miss), miss[:10])
