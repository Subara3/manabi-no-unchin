"""「ひとり引く」画面（web/sim.html）用の全国の分布を作る。

web/data/commute/*.json の行から、1年の運賃（補助前・補助後）の人数の分布を1,000円きざみで数え、
web/data/commute/dist.json に書く。引いた人が「全国で上から何%か」を出すのに使う。
使い方：python -I tools/sim_stats.py（commute.mjs と commute_support.py のあと）
"""
import glob
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(ROOT, 'web', 'data', 'commute')
STEP, TOP = 1000, 600  # 1,000円きざみ、60万円以上は最後の箱
FREE = ('walk', 'walk_far')  # 費用0円として数える
PAID = ('bus', 'rail')


def main():
    gross = [0.0] * (TOP + 1)
    net = [0.0] * (TOP + 1)
    groups = {}
    total = 0.0
    for f in glob.glob(os.path.join(DIR, '*.json')):
        if os.path.basename(f) in ('index.json', 'dist.json'):
            continue
        d = json.load(open(f, encoding='utf-8'))
        for m in d.get('meshes', []):
            p, st = m[3], m[4]
            total += p
            groups[st] = groups.get(st, 0) + p
            if st in FREE:
                gross[0] += p
                net[0] += p
            elif st in PAID and m[6]:
                g = m[6]
                n = m[12] if len(m) > 12 and m[12] is not None else g
                gross[min(TOP, int(g // STEP))] += p
                net[min(TOP, int(n // STEP))] += p
    out = {'step': STEP, 'top': TOP, 'total': round(total), 'known': round(sum(gross)),
           'gross': [round(x, 1) for x in gross], 'net': [round(x, 1) for x in net],
           'groups': {k: round(v) for k, v in sorted(groups.items(), key=lambda x: -x[1])}}
    json.dump(out, open(os.path.join(DIR, 'dist.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print('全体', out['total'], '費用がわかる', out['known'])


if __name__ == '__main__':
    main()
