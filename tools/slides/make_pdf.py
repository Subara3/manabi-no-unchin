"""紹介資料（slides.html）を PDF にし、確かめ用に1枚ずつ PNG も書き出す。
使い方: python tools/slides/make_pdf.py 出力のPDF [PNGのフォルダ]"""
import os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
HERE = Path(__file__).resolve().parent
out = sys.argv[1]; png = sys.argv[2] if len(sys.argv) > 2 else None
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1920, 'height': 1080})
    pg.goto((HERE / 'slides.html').as_uri()); pg.wait_for_load_state('networkidle'); pg.wait_for_timeout(500)
    pg.pdf(path=out, width='1920px', height='1080px', print_background=True)
    if png:
        os.makedirs(png, exist_ok=True)
        for i, el in enumerate(pg.locator('section.s').all(), 1):
            el.screenshot(path=os.path.join(png, f'{i:02d}.png'))
    b.close()
print('ok', out, os.path.getsize(out))
