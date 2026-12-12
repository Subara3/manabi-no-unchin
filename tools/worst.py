"""「この地域でいちばん厳しい人」を選ぶための一覧を作る。

web/data/commute/<市区町村>.json の行から、市区町村ごと・都道府県ごと・全国で、
補助を引いた後の1年の負担（一般の世帯）がいちばん重い区画を選び、web/data/worst.json に書く。
補助の見つからない区画は、補助前の額をそのまま負担とみなす。
同じ額なら、補助前の額が大きいほう、次に15〜19歳が多いほうを選ぶ。

使い方：python -I tools/worst.py（commute_support.py のあと、build_manabi.py の前）
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web', 'data')
# 額が高めに出る決まり（通学専用の定期の額が公開されていない会社）は、根拠のある額として扱わない
CAUTION = {k for k, r in json.load(open(os.path.join(ROOT, 'data', 'bus_pass_rules.json'), encoding='utf-8')).items() if isinstance(r, dict) and r.get('caution')}


def burden(m):
    net = m[12] if len(m) > 12 else None
    return net if net is not None else m[6]


CANNOT = ('too_late', 'no_return', 'no_route', 'no_stop', 'none')  # 公共交通では通えない


def main():
    idx = json.load(open(os.path.join(WEB, 'commute', 'index.json'), encoding='utf-8'))
    cities, prefs = {}, {}
    best_all = None
    # 公共交通では通えない人：人数と、いちばん人の多い区画（代表の1人として出す）
    # 値は [人数, [市区町村コード, 区画], その区画の人数]
    cn = {'all': {'all': [0, None, 0]}, 'prefs': {}, 'cities': {}}
    hard = []
    cands = []
    ledger = json.load(open(os.path.join(ROOT, 'data', 'verified_claims.json'), encoding='utf-8'))['claims']
    status = {x['code']: x for x in ledger if x.get('kind', 'burden') == 'burden'}
    # 補助で軽くしている地域：台帳で confirmed のものだけ。[市区町村コード, 大きな数字, 単位, 数字の説明, 文, 根拠の名前]
    links = lambda x, whats=None: [[e['title'], e['url']] for e in x['evidence'] if e.get('url') and (whats is None or e['what'] in whats)]
    good = [[x['code'], x['big'], x['unit'], x['big_label'], x['say'], '、'.join(dict.fromkeys(e['title'].split('（')[0] for e in x['evidence'])), links(x)]
            for x in ledger if x.get('kind') == 'support' and x['status'] == 'confirmed']
    # 補助の前と後：その市区町村で補助が当たる人（バス・鉄道で通い、運賃を公式の表から出せる人）の、人数で重みを付けた真ん中の例
    # good の8番目に [補助の前の1年の額, 補助の後（一般の世帯）, 当たる人数] を足す。当たる人がいなければ null
    def compare(code):
        d = json.load(open(os.path.join(WEB, 'commute', f'{code}.json'), encoding='utf-8'))
        rows = [m for m in d['meshes'] if m[4] in ('bus', 'rail') and len(m) > 14 and m[14] and m[12] is not None and m[12] < m[6]
                and (m[4] == 'rail' or (m[7] and len(m[7]) > 7 and m[7][7] and m[7][7][0] not in CAUTION))]
        if not rows:
            return None
        rows.sort(key=lambda m: m[6])
        tot = sum(m[3] for m in rows); acc = 0
        for m in rows:
            acc += m[3]
            if acc >= tot / 2:
                return [round(m[6]), round(m[12]), round(tot)]
    # 台帳に公式な例（cmp）があればそちらを使う：[補助の前, 補助の後, null, 何の例か]
    by = {x['code']: x for x in ledger if x.get('kind') == 'support' and x['status'] == 'confirmed'}
    for g in good:
        g.append(by[g[0]].get('cmp') or compare(g[0]))

    def add_cannot(bucket, key, n, code, m):
        cur = bucket.setdefault(key, [0, None, 0])
        cur[0] += n
        if cur[1] is None or m[3] > cur[2]:
            cur[1], cur[2] = [code, str(m[0])], m[3]
    for c in idx['cities']:
        d = json.load(open(os.path.join(WEB, 'commute', f"{c['code']}.json"), encoding='utf-8'))
        best = None
        cm, cnum = None, 0.0
        for m in d['meshes']:
            if m[4] in CANNOT:
                cnum += m[3]
                if cm is None or m[3] > cm[3]:
                    cm = m
            if m[4] not in ('bus', 'rail') or not m[6]:
                continue
            # 「いちばん厳しい人」に出すのは、運賃が公式の定期代から出ていて（鉄道、または bus_pass_rules のバス会社）、
            # いちばん近い高校に通う計算の人だけ。片道×280の推計や、遠い高校へ回された人は出さない
            # （2026-12-11 高い推計の裏付けを調べたら、×280 と遠回りの経路で過大になっていた。根拠のある数字だけを問題として見せる）
            official = m[4] == 'rail' or (m[7] and len(m[7]) > 7 and m[7][7] and m[7][7][0] not in CAUTION and len(m[7][5] or []) == 1)  # バスは乗り換えなしの1路線だけ（2026-12-11 上天草市の2本乗り継ぎの例）
            nearest = len(m) > 11 and m[11] and m[5] and m[11][0] == m[5][0]
            if not (official and nearest):
                continue
            key = (burden(m), m[6], m[3])
            if best is None or key > best[0]:
                best = (key, m)
        # トップに出す「通学が困難になる地域」：10万円以上の人が、判定できた人の3割以上の市区町村。
        # データで停留所や便が見つからない人は「判定できない」に含める（データにない町民バスなどで通えることがあるため、
        # 「通えない」とは出さない）。判定できた人が100人以上、かつ住む人の半分以上の市区町村に限る
        # 候補の条件：補助を引いたあと（一般の世帯）も年10万円以上の人のうち、運賃が公式の定期代から出ていて
        # （鉄道、または data/bus_pass_rules.json のバス会社）、いちばん近い高校に通う計算の人だけを数える。
        # 片道×280倍の推計だけの人や、近い高校への行き方がデータで見つからず遠い高校に回された人は数えない。
        # 画面に出すのは、このうえで data/verified_claims.json で人が根拠を確かめた（confirmed）市区町村だけ
        known = c['y15'] - c['sum'].get('unknown', 0) - cnum
        if known >= 100 and known >= c['y15'] * 0.5 and len(c['name']) <= 12:
            sure = 0.0
            for m in d['meshes']:
                if m[4] not in ('bus', 'rail') or not m[6]:
                    continue
                net = m[12] if len(m) > 12 and m[12] is not None else m[6]
                official = m[4] == 'rail' or (m[7] and len(m[7]) > 7 and m[7][7] and m[7][7][0] not in CAUTION and len(m[7][5] or []) == 1)  # バスは乗り換えなしの1路線だけ（2026-12-11 上天草市の2本乗り継ぎの例）
                nearest = len(m) > 11 and m[11] and m[5] and m[11][0] == m[5][0]
                if net >= 100000 and official and nearest:
                    sure += m[3]
            if sure / known >= 0.3:
                cands.append([c['code'], 'over10', min(100, int(sure / known * 100))])  # 「少なくとも」なので切り捨て
        if cnum:
            add_cannot(cn['cities'], c['code'], cnum, c['code'], cm)
            add_cannot(cn['prefs'], c['pref'], cnum, c['code'], cm)
            add_cannot(cn['all'], 'all', cnum, c['code'], cm)
        if best is None:
            continue
        (b, y, _), m = best
        row = [str(m[0]), b, y]
        cities[c['code']] = row
        pk = (b, y)
        if c['pref'] not in prefs or pk > tuple(prefs[c['pref']][2:4]):
            prefs[c['pref']] = [c['code'], str(m[0]), b, y]
        if best_all is None or pk > tuple(best_all[2:4]):
            best_all = [c['code'], str(m[0]), b, y]
    # 候補のうち、台帳で confirmed の市区町村だけを画面に出す。台帳にない候補は「未確認」として知らせる
    for code, kind, p in cands:
        x = status.get(code)
        if x and x['status'] == 'confirmed':
            src = '、'.join(dict.fromkeys(e['title'].split('（')[0] for e in x['evidence'] if e['what'] in ('運賃', '補助', '発言')))
            hard.append([code, kind, p, src, links(x, ('運賃', '補助', '発言'))])
    todo = [f"{code}({p}%)" for code, kind, p in cands if code not in status]
    # カードに出す、その市区町村の資料：台帳で confirmed の根拠のリンクと、card_note（推計と食い違う事情など）
    local = {}
    for x in ledger:
        if x['status'] != 'confirmed' and not x.get('card_note'):
            continue
        e = local.setdefault(x['code'], {'links': [], 'note': None})
        for t, u in links(x):
            if [t, u] not in e['links']:
                e['links'].append([t, u])
        if x.get('card_note'):
            e['note'] = x['card_note']
    print('困難な地域：候補', len(cands), '確認済み', len(hard), '未確認の候補', ' '.join(todo) or 'なし')
    rnd = lambda v: [round(v[0]), v[1]]
    out = {'note': '値は [区画, 補助後の負担（一般）, 補助前の1年の運賃]。都道府県と全国は先頭に市区町村コード。'
                   'cannot は公共交通では通えない人の [人数, [市区町村コード, いちばん人の多い区画]]',
           'all': best_all, 'prefs': prefs, 'cities': cities,
           'local': local,
           'hard': hard,
           'good': good,
           'hard_note': 'hard は [市区町村コード, 種類, 少なくとも何%, 根拠の出典の名前, [[資料の題名, URL], ...]]。data/verified_claims.json で confirmed の市区町村だけ',
           'cannot': {'all': rnd(cn['all']['all']), 'prefs': {k: rnd(v) for k, v in cn['prefs'].items()},
                      'cities': {k: rnd(v) for k, v in cn['cities'].items()}}}
    with open(os.path.join(WEB, 'worst.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print('cities', len(cities), 'prefs', len(prefs), 'all', best_all, 'cannot', out['cannot']['all'], 'hard', len(hard))


if __name__ == '__main__':
    main()
