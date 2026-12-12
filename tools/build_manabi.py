"""「まなびの運賃」の公開用フォルダ site_manabi/public/ を web/ から作る。

使い方：python -I tools/build_manabi.py → cd site_manabi → npx wrangler deploy
通学に要るファイルだけを集める（高齢者の画面・地域カルテ・時刻表データ本体は入れない）。
"""
import os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web')
OUT = os.path.join(ROOT, 'site_manabi', 'public')

FILES = {  # 元 → 公開先
    'sim.html': 'index.html',        # トップは「ひとり引く」
    'sim.js': 'sim.js',
    'sim.css': 'sim.css',
    'ogp_manabi.png': 'ogp.png',     # リンクを貼ったときの画像（tools/make_ogp.py で作る）
    'commute.html': 'map.html',      # 地図の画面（古い ?city= のURLは sim.js が map.html へ送る）
    'commute.js': 'commute.js',
    'credits_manabi.html': 'credits.html',
    'about_manabi.html': 'about.html',
    'style.css': 'style.css',
    'textsize.js': 'textsize.js',
    'count.js': 'count.js',          # 使った人の数（1つのブラウザで1人）
    'favicon.ico': 'favicon.ico',          # ファビコン（tools/make_favicon.py で作る）
    'favicon.svg': 'favicon.svg',
    'apple-touch-icon.png': 'apple-touch-icon.png',
    'data/gaps.json': 'data/gaps.json',
    'data/worst.json': 'data/worst.json',
    'data/municipal_evidence.csv': 'data/municipal_evidence.csv',  # 市区町村ごとの根拠の表（tools/evidence_table.py）
    'data/index.json': 'data/index.json',   # 時刻表データの出典・ライセンスの表示に使う
    'licenses/GTFS-RUL(ODPT).pdf': 'licenses/GTFS-RUL(ODPT).pdf',
    'media/manabi-no-unchin.mp4': 'media/manabi-no-unchin.mp4',  # 応募用の紹介動画（25MB未満に縮めたもの。git には入れない）
    'contact_manabi.html': 'contact.html',  # 問い合わせ（ODPT基本ライセンス第10条3項の問い合わせ先）  # GTFS-RUライセンスは再配布時にコピーを添える
}
LICENSE = """まなびの運賃 ― 高校に通うのに、1年でいくらかかる？

data/commute/ は、クリエイティブ・コモンズ 表示 4.0 国際（CC BY 4.0）で公開します。
https://creativecommons.org/licenses/by/4.0/deed.ja

GTFSデータリポジトリ等の各事業者の時刻表データ、国土数値情報（500mメッシュ別将来推計人口・学校・鉄道・バス停留所）、
各鉄道事業者の公式の運賃表、県・市区町村の公開資料を編集・加工して作成しました。出典の一覧は credits.html にあります。

data/towns/ は「大字・町丁目レベル位置参照情報 国土交通省」（令和7年度、19.0b、XX000-19.0b.zip）を、まなびの運賃が市区町村ごとの
町名と代表点の一覧に加工したものです（位置参照情報利用約款に従い出典を記載）。

下津井電鉄・宇野自動車・函館市企業局の時刻表（GTFS-RUライセンス ODPT版）は、通えるかの判定と運賃の推計だけに使い、
発着時刻は入れていません（案内用途には使っていません）。ライセンスの写し：licenses/GTFS-RUL(ODPT).pdf

公共交通オープンデータセンターの開発者登録が要る事業者（京王バス・西武バス・関東バス・横浜市営バスなど）の時刻表は、
公共交通オープンデータ基本ライセンス（https://developer.odpt.org/terms/data_basic_license.html）に従って使っています。
これらを使った行（バスの欄の7番目が "basic"）は CC BY 4.0 の対象外で、再配布はできません。時刻表のファイルそのものは含みません。
公共交通オープンデータセンター、公共交通オープンデータ協議会、各事業者は、推計結果の正確性・完全性について責任を負いません。
"""


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    for src, dst in FILES.items():
        d = os.path.join(OUT, dst)
        os.makedirs(os.path.dirname(d), exist_ok=True)
        shutil.copyfile(os.path.join(WEB, src), d)
    shutil.copytree(os.path.join(WEB, 'data', 'commute'), os.path.join(OUT, 'data', 'commute'))
    shutil.copytree(os.path.join(WEB, 'data', 'towns'), os.path.join(OUT, 'data', 'towns'))   # tools/make_towns.py で作る
    shutil.copytree(os.path.join(WEB, 'og'), os.path.join(OUT, 'og'))   # 共有した例の画像（tools/make_ogp_bands.py で作る）
    with open(os.path.join(OUT, 'data', 'LICENSE.txt'), 'w', encoding='utf-8') as f:
        f.write(LICENSE)
    n = sum(len(fs) for _, _, fs in os.walk(OUT))
    size = sum(os.path.getsize(os.path.join(r, x)) for r, _, fs in os.walk(OUT) for x in fs)
    print(f'{n}ファイル、{size / 1e6:.0f}MB → {OUT}')


main()
