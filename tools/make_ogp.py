"""リンクを貼ったときに出る画像（OGP、1200x630）を作る。数字は web/data/commute/ の計算結果から取る"""
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
idx = json.loads((ROOT / "web/data/commute/index.json").read_text(encoding="utf-8"))
dist = json.loads((ROOT / "web/data/commute/dist.json").read_text(encoding="utf-8"))
over10 = sum(c.get("over10", 0) for c in idx["cities"])

F = "C:/Windows/Fonts/"
bold = lambda s: ImageFont.truetype(F + "BIZ-UDGothicB.ttc", s)
reg = lambda s: ImageFont.truetype(F + "BIZ-UDGothicR.ttc", s)

W, H = 1200, 630
im = Image.new("RGB", (W, H), "#ffffff")
d = ImageDraw.Draw(im)
d.rectangle([0, 0, W, 10], fill="#1e5aa8")
d.text((72, 64), "まなびの運賃", font=bold(34), fill="#1e5aa8")
d.text((72, 118), "高校に通うのに、1年でいくらかかる？", font=bold(58), fill="#111")
d.text((72, 222), "公共交通で近くの公立高校に通うと、1年の運賃が10万円以上になる15〜19歳は", font=reg(27), fill="#333")
d.text((72, 260), f"少なくとも 約{over10 / 10000:.1f}万人", font=ImageFont.truetype(F + "YuGothB.ttc", 64), fill="#a12a2a")

# 全国の分布（1万円きざみ、30万円以上はまとめる）。高さは人数どおり、10万円以上を赤で塗り、軸の下に赤い帯で範囲を示す
per = 10000 // dist["step"]
bins = [0] * 31
for i, v in enumerate(dist["gross"][1:], 1):
    bins[min(30, i // per)] += v
mx = max(bins)
x0, y0, bw, bh = 72, 540, 1056 / 31, 150
for i, v in enumerate(bins):
    h = v / mx * bh
    d.rectangle([x0 + i * bw + 2, y0 - h, x0 + (i + 1) * bw - 2, y0], fill="#a12a2a" if i >= 10 else "#c9cfd6")
d.line([x0, y0 + 1, x0 + 1056, y0 + 1], fill="#999", width=2)
d.rectangle([x0 + 10 * bw + 2, y0 + 3, x0 + 1056, y0 + 7], fill="#a12a2a")
for lab, i in (("0円", 0), ("10万円", 10), ("20万円", 20), ("30万円以上", 30)):
    tw = d.textlength(lab, font=reg(20))
    x = x0 + i * bw + (0 if i == 0 else bw / 2 - tw / 2 if i < 30 else bw - tw)
    d.text((x, y0 + 12), lab, font=reg(20), fill="#666")
d.text((W - 72 - d.textlength("全国の時刻表と運賃のオープンデータで推計", font=reg(20)), 590),
       "全国の時刻表と運賃のオープンデータで推計", font=reg(20), fill="#888")
im.save(ROOT / "web/ogp_manabi.png", optimize=True)
print("ok", round(over10))
