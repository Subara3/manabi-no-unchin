"""まなびの運賃のファビコンを作る（web/favicon.svg, web/favicon.ico, web/apple-touch-icon.png）。
紺の角丸の四角に、白い路線（家の駅 → 曲がって → 高校）と、終点の赤い丸。
使い方: python tools/make_favicon.py（Pillow が要る）"""
import os
from PIL import Image, ImageDraw

WEB = os.path.join(os.path.dirname(__file__), '..', 'web')
NAVY, WHITE, RED = (29, 39, 56), (255, 255, 255), (200, 67, 28)
# 64×64 の座標で描く
LINE = [(12, 48), (32, 48), (49, 20)]
STOPS = [(12, 48), (32, 48)]
END = (49, 20)

SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" rx="14" fill="#1d2738"/>
<polyline points="{' '.join(f'{x},{y}' for x, y in LINE)}" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
{''.join(f'<circle cx="{x}" cy="{y}" r="4.5" fill="#1d2738" stroke="#fff" stroke-width="3"/>' for x, y in STOPS)}
<circle cx="{END[0]}" cy="{END[1]}" r="8" fill="#c8431c" stroke="#fff" stroke-width="3.5"/>
</svg>
"""

def draw(size, radius=14):
    k = size * 4 / 64
    im = Image.new('RGBA', (size * 4, size * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, size * 4 - 1, size * 4 - 1], radius=radius * k, fill=NAVY)
    pts = [(x * k, y * k) for x, y in LINE]
    d.line(pts, fill=WHITE, width=round(5 * k), joint='curve')
    for x, y in pts:
        r = 2.5 * k
        d.ellipse([x - r, y - r, x + r, y + r], fill=WHITE)
    for x, y in STOPS:
        x, y = x * k, y * k
        d.ellipse([x - 6 * k, y - 6 * k, x + 6 * k, y + 6 * k], fill=WHITE)
        d.ellipse([x - 3 * k, y - 3 * k, x + 3 * k, y + 3 * k], fill=NAVY)
    x, y = END[0] * k, END[1] * k
    d.ellipse([x - 9.75 * k, y - 9.75 * k, x + 9.75 * k, y + 9.75 * k], fill=WHITE)
    d.ellipse([x - 6.25 * k, y - 6.25 * k, x + 6.25 * k, y + 6.25 * k], fill=RED)
    return im.resize((size, size), Image.LANCZOS)

def main():
    open(os.path.join(WEB, 'favicon.svg'), 'w', encoding='utf-8').write(SVG)
    draw(48).save(os.path.join(WEB, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)])
    touch = Image.new('RGB', (180, 180), NAVY)   # iOS は角を自分で丸めるので四角いまま
    touch.paste(draw(180, radius=0).convert('RGB'))
    touch.save(os.path.join(WEB, 'apple-touch-icon.png'))
    draw(512).save(os.path.join(os.path.dirname(__file__), '..', 'web', 'favicon-512.png'))
    print('ok')

if __name__ == '__main__':
    main()
