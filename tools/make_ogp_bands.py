"""共有した例のリンクに出す画像（1200x630）を、1年の運賃の区分ごとに作る。web/og/band-<区分>.png
区分は sim.js の BANDS と同じ。どの画像を出すかは site_manabi/src/index.js が決める。"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/og"
OUT.mkdir(exist_ok=True)
F = "C:/Windows/Fonts/"
bold = lambda s: ImageFont.truetype(F + "BIZ-UDGothicB.ttc", s)
reg = lambda s: ImageFont.truetype(F + "BIZ-UDGothicR.ttc", s)

BANDS = [  # key, 大きな文字, 色, 帯のラベル
    ("free", "定期券はいりません", "#5f7a90", "0円"),
    ("c3", "1年 3万円未満", "#c98a4a", "3万円未満"),
    ("c5", "1年 3万〜5万円", "#d9824a", "3万〜5万"),
    ("c10", "1年 5万〜10万円", "#d0642f", "5万〜10万"),
    ("c20", "1年 10万〜20万円", "#b23a1f", "10万〜20万"),
    ("c99", "1年 20万円以上", "#7a1d12", "20万円以上"),
    ("nofare", "通えるけれど、運賃がわからない", "#9a8530", None),
    ("cannot", "データでは判定できない", "#6f6a8a", None),
]
STRIP = [b for b in BANDS if b[3]]

W, H = 1200, 630
for key, big, col, _ in BANDS:
    im = Image.new("RGB", (W, H), "#ffffff")
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, W, 10], fill="#1e5aa8")
    d.text((72, 60), "まなびの運賃", font=bold(34), fill="#1e5aa8")
    d.text((72, 140), "この例の15〜19歳が、近くの公立高校に公共交通で通うと", font=reg(30), fill="#333")
    size = 96
    while d.textlength(big, font=bold(size)) > W - 144:
        size -= 4
    d.text((72, 200), big, font=bold(size), fill=col)
    d.text((72, 200 + size + 26), "時刻表と運賃のオープンデータから出した推計です", font=reg(26), fill="#5b6573")
    # 区分の帯：この例の区分だけ色を濃くする
    x0, y0, w = 72, 470, (W - 144) / len(STRIP)
    for i, (k, _, c, lab) in enumerate(STRIP):
        on = k == key
        d.rectangle([x0 + i * w + 3, y0, x0 + (i + 1) * w - 3, y0 + (22 if on else 12)], fill=c if on else "#d9dee5")
        f = bold(22) if on else reg(20)
        tw = d.textlength(lab, font=f)
        d.text((x0 + i * w + w / 2 - tw / 2, y0 + 34), lab, font=f, fill="#1d2738" if on else "#8a93a0")
    foot = "manabi-no-unchin.subara3.workers.dev"
    d.text((W - 72 - d.textlength(foot, font=reg(20)), 584), foot, font=reg(20), fill="#8a93a0")
    im.save(OUT / f"band-{key}.png", optimize=True)
print("ok", len(BANDS))
