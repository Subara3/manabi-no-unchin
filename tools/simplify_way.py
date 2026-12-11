"""経路のファイル（data/commute/way/）の鉄道の線を、形を崩さない範囲で点を減らす（Douglas-Peucker、約30m）。
使い方: python -I tools/simplify_way.py [フォルダ]（省略時は web/data/commute/way）"""
import json, os, sys

TOL = 0.0003  # 度。約30m

def rdp(pts, tol):
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (y1, x1), (y2, x2) = pts[a], pts[b]
        dy, dx = y2 - y1, x2 - x1
        L = (dx * dx + dy * dy) ** 0.5 or 1e-12
        best, bi = 0, -1
        for i in range(a + 1, b):
            y, x = pts[i]
            d = abs(dy * (x - x1) - dx * (y - y1)) / L
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]

def main():
    d = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'web', 'data', 'commute', 'way')
    before = after = 0
    for f in os.listdir(d):
        p = os.path.join(d, f)
        w = json.load(open(p, encoding='utf-8'))
        for legs in w.values():
            for l in legs:
                if l[0] != 'r':
                    continue
                pts = [(l[1][i], l[1][i + 1]) for i in range(0, len(l[1]), 2)]
                before += len(pts)
                pts = rdp(pts, TOL)
                after += len(pts)
                l[1] = [round(v, 4) for q in pts for v in q]
        json.dump(w, open(p, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print('rail points', before, '->', after)

if __name__ == '__main__':
    main()
