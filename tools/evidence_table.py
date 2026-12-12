"""市区町村ごとの「算定の根拠の表」を作る。
推計の出力（web/data/commute）と、根拠の台帳（バス会社の定期の決まり・鉄道会社の運賃表・補助・地域の確認）をつないで、
1市区町村1行にする。どの人数が公式の表から出した額で、どの人数が片道×280の推計かを、10万円以上の人についても分けて数える。

出力
  data/evidence/municipal_evidence.csv  … 表計算ソフトで開く用（UTF-8 BOM つき）
  data/evidence/municipal_evidence.json … 同じ中身と、全国の集計
  web/data/municipal_evidence.csv       … サイトの出典のページから落とせる写し
使い方: python -I tools/evidence_table.py
"""
import csv, glob, json, os, collections

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web', 'data', 'commute')
OUT = os.path.join(ROOT, 'data', 'evidence')
Y10 = 100000

idx = json.load(open(os.path.join(WEB, 'index.json'), encoding='utf-8'))
bus_rules = {k: v for k, v in json.load(open(os.path.join(ROOT, 'data', 'bus_pass_rules.json'), encoding='utf-8')).items() if not k.startswith('_')}
for k, v in bus_rules.items():  # 共通定期（minOf）は、元の会社の表のうち安いほうを使う
    if v.get('method') == 'minOf':
        v.setdefault('name', '熊本の4社の共通の扱い（' + '・'.join(bus_rules[r]['name'] for r in v['rules']) + 'の表の安いほう）')
        v.setdefault('source', {'url': ' '.join(bus_rules[r]['source']['url'] for r in v['rules'])})
rail = {}
for f in glob.glob(os.path.join(ROOT, 'data', 'fares', 'rail', '*.json')):
    d = json.load(open(f, encoding='utf-8'))
    srcs = d.get('sources') or []
    rail[d['operator']] = {'checked': d.get('checked'), 'url': srcs[0]['url'] if srcs else '', 'title': srcs[0].get('title', '') if srcs else ''}
schemes = {}
for f in glob.glob(os.path.join(ROOT, 'data', 'commute_support', '*.json')):
    if os.path.basename(f).startswith('_'):
        continue
    for s in json.load(open(f, encoding='utf-8')):
        schemes[s['id']] = s
calc = json.load(open(os.path.join(ROOT, 'data', 'commute_support', '_calc.json'), encoding='utf-8'))
feeds_meta = {f['id']: f for f in json.load(open(os.path.join(ROOT, 'web', 'data', 'index.json'), encoding='utf-8'))['feeds']}
ledger = collections.defaultdict(list)
for x in json.load(open(os.path.join(ROOT, 'data', 'verified_claims.json'), encoding='utf-8'))['claims']:
    ledger[x['code']].append(x)

# 補助の年度が古い・書いていないもの（今も続いているかを確かめたいもの）
def old_year(s):
    fy = s.get('fiscal_year') or ''
    return not any(k in fy for k in ('令和8', '令和７', '令和7', '2026', '2025', '令和８'))


def basis(m):
    """区画の行の運賃の決め方: rail（鉄道会社の公式の表・JRの規則）/ bus_table（バス会社の公式の定期の表）/ bus_est（片道×280の推計）"""
    if m[4] == 'rail':
        return 'rail'
    r = m[7][7] if len(m[7]) > 7 else None
    if r and bus_rules.get(r[0], {}).get('caution'):
        return 'bus_high'   # 誰でも買える定期で計算（通学専用の定期の額が非公開。高めに出る）
    return 'bus_table' if r else 'bus_est'


rows, nat = [], collections.Counter()
for c in idx['cities']:
    d = json.load(open(os.path.join(WEB, f"{c['code']}.json"), encoding='utf-8'))
    n = collections.Counter(); n10 = collections.Counter(); net10 = collections.Counter()
    bus_used = collections.Counter(); rail_used = collections.Counter(); sup_used = collections.Counter()
    for m in d['meshes']:
        if m[4] not in ('bus', 'rail') or not m[6]:
            continue
        b = basis(m); p = m[3]
        n[b] += p
        if m[6] >= Y10:
            n10[b] += p
            if len(m) > 12 and m[12] is not None and m[12] >= Y10:
                net10[b] += p
            elif len(m) <= 12:
                net10[b] += p
        if b in ('bus_table', 'bus_high'):
            bus_used[m[7][7][0]] += p
        if b == 'rail':
            rail_used[m[8][4]] += p
        for sid in (m[14] if len(m) > 14 and m[14] else []):
            sup_used[sid] += p
    tot, tot10, totnet = sum(n.values()), sum(n10.values()), sum(net10.values())
    est10 = n10['bus_est']
    flags = []
    if tot10 >= 5 and est10 / tot10 > 0.5:
        flags.append('10万円以上の人の半分超が片道×280の推計')
    if bus_used.get('nouhi'):
        flags.append('濃飛バスは通学定期の額が公開されていないので、誰でも買えるエコパスの額で計算（高めに出る。中津川市の算定例では通学定期はエコパスの約6割）')
    listed = c.get('supports') or []
    old = [sid for sid in listed if sid in schemes and old_year(schemes[sid])]
    if old:
        flags.append('補助の資料に新しい年度の記載がない：' + '、'.join(schemes[s]['name'] for s in old))
    led = ledger.get(c['code'], [])
    for x in led:  # 台帳で残っている確かめたいこと
        flags += [o for o in x.get('open') or [] if o not in flags]
    lst = lambda cnt, f: ' ／ '.join(f(k, v) for k, v in cnt.most_common())
    row = {
        'コード': c['code'], '都道府県': c['pref'], '市区町村': c['name'],
        '15〜19歳': round(c.get('y15') or 0),
        'バス・鉄道で費用がわかる人': round(tot),
        'うち鉄道（JRの規則・各社の公式の表）': round(n['rail']),
        'うちバス（会社の公式の定期の表）': round(n['bus_table']),
        'うちバス（片道×280の推計）': round(n['bus_est']),
        'うちバス（通学定期の額が非公開のため誰でも買える定期で計算。高めに出る）': round(n['bus_high']),
        '1年10万円以上': round(tot10),
        '10万円以上のうち公式の表から': round(n10['rail'] + n10['bus_table']),
        '10万円以上のうち片道×280の推計': round(est10),
        '10万円以上のうち誰でも買える定期で計算（高めに出る）': round(n10['bus_high']),
        '補助を引いても10万円以上（一般の世帯）': round(c['over10_net']['general']) if c.get('over10_net') else round(totnet),
        '使った時刻表（提供元・ライセンス）': ' ／ '.join(f"{feeds_meta[f].get('org') or feeds_meta[f].get('credit')}「{feeds_meta[f].get('name')}」（{feeds_meta[f].get('license')}、{feeds_meta[f].get('source')}）" for f in d.get('feeds') or [] if f in feeds_meta),
        '使ったバスの定期の表': lst(bus_used, lambda k, v: f"{bus_rules[k]['name']}（{round(v)}人） {bus_rules[k]['source']['url']}"),
        '使った鉄道の運賃表': lst(rail_used, lambda k, v: f"{k}（{round(v)}人）" + (f" {rail[k]['url']}" if k in rail else '（JRの旅客営業規則）')),
        '推計に使った補助': lst(sup_used, lambda k, v: f"{schemes[k]['name']}（{schemes[k].get('fiscal_year') or '年度の記載なし'}、{round(v)}人） {schemes[k]['source']['url']}" if k in schemes else k),
        'この地域の補助（一覧に出すだけのものを含む）': ' ／ '.join(f"{schemes[s]['name']}（{'推計に使う' if isinstance(calc.get(s), dict) and calc[s].get('calc') else '一覧だけ'}）" for s in listed if s in schemes),
        '地域の確認（台帳）': ' ／ '.join(f"{x['status']}{'・補助の地域' if x.get('kind') == 'support' else ''}：{x.get('summary') or x.get('say', '')}" for x in led),
        '確かめたい点': ' ／ '.join(flags),
    }
    rows.append(row)
    for k in ('バス・鉄道で費用がわかる人', 'うち鉄道（JRの規則・各社の公式の表）', 'うちバス（会社の公式の定期の表）', 'うちバス（片道×280の推計）',
              'うちバス（通学定期の額が非公開のため誰でも買える定期で計算。高めに出る）',
              '1年10万円以上', '10万円以上のうち公式の表から', '10万円以上のうち片道×280の推計', '10万円以上のうち誰でも買える定期で計算（高めに出る）'):
        nat[k] += row[k]

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'municipal_evidence.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)
import shutil; shutil.copy(os.path.join(OUT, 'municipal_evidence.csv'), os.path.join(ROOT, 'web', 'data', 'municipal_evidence.csv'))  # サイトからも落とせるように
json.dump({'_説明': __doc__.strip().splitlines()[0], '全国': dict(nat), 'cities': rows},
          open(os.path.join(OUT, 'municipal_evidence.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('市区町村', len(rows))
for k, v in nat.items():
    print(f'{k}: {v:,}')
print('確かめたい点がある市区町村', sum(1 for r in rows if r['確かめたい点']))
