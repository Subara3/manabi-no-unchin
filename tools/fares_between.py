"""運賃表に載っていない途中の停留所の運賃を、決まりから確実にわかる組だけ足す（下電バス）。

下電バスの「運賃表の見方」（https://shimoden.net/rosen/rosen/unchin/mikata.html）によると、運賃表に載っていない
停留所は「指定停留所」（三角の向いている運賃区界停留所の運賃）か「外方扱停留所」（乗るときは手前、降りるときは先の
直近の区界停留所の運賃）。どちらでも、運賃は「前後どちらかの直近の区界停留所」の運賃になる。
どの停留所がどちらの扱いかは路線図の記号でしかわからないので、前後どちらの区界で数えても運賃が同じになる組だけを足す
（どちらの扱いでも同じ額になるので、記号を読まなくても確か）。

使い方: python -I tools/fares_between.py   （data/fares/bus/shimoden.json の route_pairs_between を作り直す）
"""
import csv
import json
import os
import sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JOBS = [('shimoden.json', os.path.join(ROOT, 'data', 'gtfs', 'odpt', 'odpt__shimoden-bus'))]


def rows(d, name):
    with open(os.path.join(d, name), encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def main():
    for jf, gdir in JOBS:
        p = os.path.join(ROOT, 'data', 'fares', 'bus', jf)
        d = json.load(open(p, encoding='utf-8'))
        fare = {}
        for rid, a, b, y in d['route_pairs']:
            fare[(rid, a, b)] = y
        bounds = defaultdict(set)
        for rid, a, b in fare:
            bounds[rid].update((a, b))
        zone = {s['stop_id']: s.get('zone_id') or s['stop_id'] for s in rows(gdir, 'stops.txt')}
        trip_route = {t['trip_id']: t['route_id'] for t in rows(gdir, 'trips.txt')}
        seqs = defaultdict(list)
        for st in rows(gdir, 'stop_times.txt'):
            if trip_route.get(st['trip_id']) in bounds:
                seqs[st['trip_id']].append((int(st['stop_sequence']), zone.get(st['stop_id'])))
        out, conflict = {}, set()
        for tid, seq in seqs.items():
            rid = trip_route[tid]
            zs = [z for _, z in sorted(seq)]
            B = bounds[rid]
            idx = [i for i, z in enumerate(zs) if z in B]
            if len(idx) < 2:
                continue

            def cands(i):
                if zs[i] in B:
                    return [i]
                before = [j for j in idx if j < i]
                after = [j for j in idx if j > i]
                if not before or not after:   # 区界の外側（端）の停留所は決まりで決められない
                    return None
                return [before[-1], after[0]]
            for i in range(len(zs)):
                ci = cands(i)
                if not ci:
                    continue
                for k in range(i + 1, len(zs)):
                    if zs[i] in B and zs[k] in B:
                        continue   # 表に載っている組
                    ck = cands(k)
                    if not ck:
                        continue
                    vals = set()
                    for a in ci:
                        for b in ck:
                            if a >= b:
                                vals.add(None)   # 同じ区界どうし・逆向きになる組み合わせは額が決まらない
                            else:
                                vals.add(fare.get((rid, zs[a], zs[b])))
                    if len(vals) != 1 or None in vals:
                        continue
                    key = (rid, zs[i], zs[k])
                    v = vals.pop()
                    if key in out and out[key] != v:
                        conflict.add(key)
                    out[key] = v
        for k in conflict:
            out.pop(k, None)
        d['route_pairs_between'] = [[r, a, b, v] for (r, a, b), v in sorted(out.items())]
        d['between_note'] = ('運賃表に載っていない途中の停留所の組のうち、前後どちらの直近の運賃区界停留所で数えても運賃が同じになる組だけ'
                             '（会社の「運賃表の見方」：指定停留所は三角の向いている区界、外方扱停留所は乗るときは手前・降りるときは先の区界の運賃）。'
                             'tools/fares_between.py が作る')
        d.setdefault('sources', [])
        if not any('mikata' in s['url'] for s in d['sources']):
            d['sources'].append({'url': 'https://shimoden.net/rosen/rosen/unchin/mikata.html', 'title': '運賃表の見方 ｜ 下電バス',
                                 'sha256': 'a5fc40ec630b77a19b5b4f294b2ad8725bf3382939c88c0fab7007956c87f93f', 'fetched': '2026-12-11'})
        json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        print(jf, 'routes', len(bounds), 'trips', len(seqs), 'added', len(out), 'conflict', len(conflict))


if __name__ == '__main__':
    sys.exit(main())
