"""地図の画面の入口（全国の市区町村の丸）に使う、市区町村ごとの位置と割合をまとめる。

出力: web/data/commute/overview.json
  cities: [[コード, 緯度, 経度, 15〜19歳, 費用がわかる人, 補助を引いても10万円以上（一般の世帯）, 判定できない人, 推計に使った補助があれば1], ...]
位置は区画の15〜19歳の人数で重みを付けた中心。
"""
import json, os

WEB = os.path.join(os.path.dirname(__file__), '..', 'web', 'data', 'commute')
NODATA = {'unknown', 'too_late', 'no_return', 'no_route', 'no_stop', 'none'}

def main():
    idx = json.load(open(os.path.join(WEB, 'index.json'), encoding='utf-8'))
    calc = json.load(open(os.path.join(WEB, '..', '..', '..', 'data', 'commute_support', '_calc.json'), encoding='utf-8'))
    used = lambda c: any(isinstance(calc.get(i), dict) and calc[i].get('calc') for i in c.get('supports') or [])
    out = []
    for c in idx['cities']:
        d = json.load(open(os.path.join(WEB, c['code'] + '.json'), encoding='utf-8'))
        w = sum(m[3] for m in d['meshes']) or 1
        lat = sum(m[1] * m[3] for m in d['meshes']) / w
        lon = sum(m[2] * m[3] for m in d['meshes']) / w
        paid = sum(m[3] for m in d['meshes'] if m[4] in ('bus', 'rail'))
        nod = sum(m[3] for m in d['meshes'] if m[4] in NODATA)
        g10 = (c.get('over10_net') or {}).get('general', 0)
        out.append([c['code'], round(lat, 4), round(lon, 4), round(c['y15']), round(paid), round(g10), round(nod), 1 if used(c) else 0])
    names = {c['code']: c['pref'] + c['name'] for c in idx['cities']}
    json.dump({'note': __doc__.strip().splitlines()[2], 'cities': out, 'names': names}, open(os.path.join(WEB, 'overview.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print('cities', len(out))

if __name__ == '__main__':
    main()
