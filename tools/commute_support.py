"""通学費の推計（web/data/commute/）に、県・市町村の補助を当てて「補助を引いた家庭の負担」を足す。

使い方：python -I tools/commute_support.py
入力：data/commute_support/<地域>.json（制度）と _calc.json（推計に使うかと条件）
出力：web/data/commute/<code>.json の各行の末尾に [一般の世帯の負担, 非課税の世帯の負担, [当てた制度のid]] を足す
      （補助が当たらない行は足さない）。index.json の各市区町村に over10_net などを足し、制度の一覧を supports に入れる。
重ねて受けられるかは制度ごとに書かれていないことが多いので、いちばん大きい補助1つだけを当てる（負担を少なく見すぎない）。
"""
import glob, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SUP = os.path.join(ROOT, 'data', 'commute_support')
OUT = os.path.join(ROOT, 'web', 'data', 'commute')
SCEN = {'general': {'none', 'most'}, 'hikazei': {'none', 'most', 'low', 'hikazei', 'hitorioya'}}  # 2つめは「所得の低い世帯・ひとり親の世帯」

calc = json.load(open(os.path.join(SUP, '_calc.json'), encoding='utf-8'))
schemes = []
for f in sorted(glob.glob(os.path.join(SUP, '*.json'))):
    if os.path.basename(f).startswith('_'):
        continue
    for s in json.load(open(f, encoding='utf-8')):
        s['_calc'] = calc.get(s['id'])
        schemes.append(s)
schools = {}
for f in glob.glob(os.path.join(ROOT, 'data', 'ksj', 'p29', '*.json')):
    for s in json.load(open(f, encoding='utf-8')):
        schools.setdefault(s['name'], s)


def subsidy(s, year):
    r = (s.get('_calc') or {}).get('rule') or s['rule']  # _calc.json の rule があれば推計ではそちらを使う（原文が表などで other のとき）
    t = r['type']
    if t == 'over_cap':
        v = max(0.0, year / 12 - r['cap_month']) * r.get('rate', 1.0) * 12
    elif t == 'rate':
        v = year * r['rate']
    elif t == 'free':
        v = year
    elif t == 'fixed':
        v = r['amount_month'] * 12 if r.get('amount_month') else r['amount']
    elif t == 'pay_cap':  # 家庭の負担を「定期代×rate、ただし月 cap_month まで」にする制度（中津川市）
        v = year - min(year * r['rate'], r['cap_month'] * 12)
    elif t == 'flat_pass':
        v = max(0.0, year - r['pay_month'] * 12)
    else:
        return 0
    if r.get('max_year'):
        v = min(v, r['max_year'])
    return min(v, year)


def applies(s, city, row):
    c = s['_calc']
    if not c or not c.get('calc'):
        return False
    if not any(city == k or city[:2] == k for k in s['codes']):
        return False
    st = row[4]
    mode_ok = (st == 'bus' and 'bus' in c['modes']) or (st == 'rail' and ('rail' in c['modes'] or row[8][4] in c['modes']))
    if not mode_ok:
        return False
    if st == 'bus' and c.get('bus_routes'):  # 特定の路線のバスだけ：行きの経路の路線名がすべて一覧のどれかを含むとき
        rs = row[7][5] or []
        if not rs or not all(any(k in r for k in c['bus_routes']) for r in rs):
            return False
    if city in c.get('exclude_codes', []):  # 「町外から通う生徒だけ」など
        return False
    if c.get('min_km') and row[5][1] < c['min_km'] * 1000:  # 距離の条件。直線距離で見る（道のりより短いので、当てる側に甘くならない）
        return False
    if c.get('min_cost_year') and row[6] < c['min_cost_year']:  # 「月1万円を超える定期の人に」など
        return False
    if row[5][0] in c.get('school_not', []):  # 「その高校以外に通う生徒に」の制度
        return False
    sc = schools.get(row[5][0]) or {}
    if isinstance(c['school'], list):  # 特定の高校だけ：学校名（P29の表記）の一覧
        return row[5][0] in c['school']
    if c['school'] == 'same_city' and sc.get('city') != city:
        return False
    if c['school'] == 'pref' and sc.get('kind') != 2:
        return False
    return True


def main():
    idx_path = os.path.join(OUT, 'index.json')
    idx = json.load(open(idx_path, encoding='utf-8'))
    unknown = [s['id'] for s in schemes if s['_calc'] is None]
    if unknown:
        print('_calc.json にない制度（推計に使わない）:', ', '.join(unknown), file=sys.stderr)
    hit = 0
    for c in idx['cities']:
        p = os.path.join(OUT, c['code'] + '.json')
        d = json.load(open(p, encoding='utf-8'))
        rel = [s for s in schemes if s['_calc'] and s['_calc'].get('calc') and any(c['code'] == k or c['code'][:2] == k for k in s['codes'])]
        o10 = {'general': 0.0, 'hikazei': 0.0}
        o20 = {'general': 0.0, 'hikazei': 0.0}
        for row in d['meshes']:
            del row[12:]
            if row[4] not in ('bus', 'rail') or not row[6]:
                continue
            year = row[6]
            net, used = {}, set()
            for sc_name, inc in SCEN.items():
                best, bid = 0, None
                for s in rel:
                    if s['_calc']['income'] in inc and applies(s, c['code'], row):
                        v = subsidy(s, year)
                        if v > best:
                            best, bid = v, s['id']
                net[sc_name] = round(year - best)
                if bid:
                    used.add(bid)
            for k in o10:
                o10[k] += row[3] if net[k] >= 100000 else 0
                o20[k] += row[3] if net[k] >= 200000 else 0
            if used:
                row[12:] = [net['general'], net['hikazei'], sorted(used)]
                hit += row[3]
        c['over10_net'] = {k: round(v) for k, v in o10.items()}
        c['over20_net'] = {k: round(v) for k, v in o20.items()}
        c['supports'] = [s['id'] for s in schemes if any(c['code'] == k or c['code'][:2] == k for k in s['codes'])]
        json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    idx['supports'] = [{k: s[k] for k in ('id', 'level', 'pref', 'codes', 'name', 'fiscal_year', 'targets', 'income_limit', 'rule', 'conditions', 'source') if k in s}
                       | {'calc': bool(s['_calc'] and s['_calc'].get('calc')), 'why': (s['_calc'] or {}).get('why'), 'income': (s['_calc'] or {}).get('income')}
                       for s in schemes]
    json.dump(idx, open(idx_path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(f'制度 {len(schemes)}件、補助が当たった15〜19歳 約{round(hit)}人')


main()
