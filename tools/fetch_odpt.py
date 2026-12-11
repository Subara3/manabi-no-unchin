"""GTFSデータリポジトリ以外で、ログインなしで取れるGTFSを取得する（ODPTの公開窓口、自治体のオープンデータなど）。

data/gtfs/odpt/<ID>/ に展開し、data/gtfs/odpt/catalog.json に記録する（build_all.py が読む）。
使い方: python tools/fetch_odpt.py
"""

import io
import json
import subprocess
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "gtfs" / "odpt"
BY = ("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/deed.ja")
CC0 = ("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/deed.ja")
# GTFS-RUライセンス（ODPT版）：案内用途以外は改変・再配布が自由（ライセンスのコピーを添える）。案内用途は事業者の事前承認が要る。
# まなびの運賃では「通えるか」の判定と運賃だけに使い、発着時刻は画面にもデータにも出さない（"ru": True）。2026-12-10 ユーザー了承
RU = ("GTFS-RUライセンス（ODPT版）", "https://gtfs-jp.org/GTFS-RUL(ODPT).pdf")
# 北海道オープンデータプラットフォーム（HODaP）：データセットの表示は「クリエイティブ・コモンズ 表示」。版の記載がないので、
# 利用規約第2条の既定（CC BY 2.1 JP）として扱う。使う前に利用登録フォームの記入が要る（2026-12-06 本人が記入済み）
# 公共交通オープンデータ基本ライセンス：ODPTの開発者登録（アクセストークン）が要る。成果物は公開してよいが、
# 元のデータを復元できる派生データは配らない（第8条4項）。時刻表のファイルはサイトに置かない。2026-12-10
BASIC = ("公共交通オープンデータ基本ライセンス", "https://developer.odpt.org/terms/data_basic_license.html")
TOKEN_FILE = Path.home() / "odpt_token.txt"  # トークンはプロジェクトの外に置く。画面にもファイルにも出さない
HODAP = ("CC BY（北海道オープンデータプラットフォーム利用規約）", "https://pf.hoda.jp/terms/")
# 利用条件はODPTのカタログ（ckan.odpt.org）の各データセットで確認したもの（2026-12-06）
FEEDS = [
    {"id": "odpt__toei-bus", "org": "東京都交通局", "name": "都営バス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/Toei/data/ToeiBus-GTFS.zip",
     "page": "https://ckan.odpt.org/dataset/b_bus_gtfs_jp-toei", "license": BY,
     "credit": "東京都交通局・公共交通オープンデータ協議会"},
    {"id": "odpt__toei-train", "org": "東京都交通局", "name": "都営地下鉄・東京さくらトラム・日暮里・舎人ライナー", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/Toei/data/Toei-Train-GTFS.zip",
     "page": "https://ckan.odpt.org/dataset/train-toei", "license": BY,
     "credit": "東京都交通局・公共交通オープンデータ協議会"},
    {"id": "odpt__sendai-bus", "org": "仙台市交通局", "name": "仙台市営バス", "pref": 4,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/SendaiMunicipal/bus_realtime_information.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/sendai_municipal_bus_realtime_information", "license": BY,
     "credit": "仙台市交通局"},  # 1ファイルが2〜4週間分。月に2回ほど取り直す
    {"id": "bodik__nagoya-bus", "org": "名古屋市交通局", "name": "名古屋市営バス", "pref": 23,
     "url": "https://data.bodik.jp/dataset/c5794008-8053-42ab-99b9-ee7f6fdf9a9e/resource/125a1d12-7df6-489c-abde-911856e05d1b/download/20260328_bus-gtfs-jp.zip",
     "page": "https://data.bodik.jp/dataset/231002_7109030000_bus-gtfs-jp", "license": BY,
     "credit": "名古屋市", "source": "名古屋市オープンデータ（BODIK）"},
    {"id": "bodik__oitakotsu", "org": "大分交通", "name": "路線バス（大分きゃんバスを含む）", "pref": 44,
     "url": "https://data.bodik.jp/dataset/09f3116a-418d-42be-9bd5-4d395c7b3467/resource/899d5ccc-75ee-48a8-bc96-e241a6a0c0cd/download/gtfs04_oitakotsu.zip",
     "page": "https://data.bodik.jp/dataset/440001_gtfs04_oitakotsu", "license": BY,
     "credit": "大分県", "source": "大分県オープンデータ（BODIK）"},
    {"id": "bodik__oita-highway", "org": "大分交通・西鉄バス・大分バス・長崎県営バス・長崎バス", "name": "大分発着の高速バス", "pref": 44,
     "url": "https://data.bodik.jp/dataset/4e332c7a-3ac9-4c7a-a4b0-f78665e635da/resource/3ece7365-9739-4c5d-92a8-f008922325ff/download/gtfs10_highway02oitakotsu.zip",
     "page": "https://data.bodik.jp/dataset/440001_gtfs10_highwaybus", "license": BY,
     "credit": "大分県", "source": "大分県オープンデータ（BODIK）"},
    {"id": "hodap__hokkaido-chuo", "org": "北海道中央バス", "name": "路線バス", "pref": 1,
     "url": "https://ckan.hoda.jp/dataset/24d1dd70-5395-4d6b-b41f-0d83e8eabdb9/resource/dbadfccc-670e-49b9-be77-c3f346ee3160/download/hokkaido_chuo.zip",
     "page": "https://ckan.hoda.jp/dataset/gtfs-data", "license": HODAP,
     "credit": "公共交通GTFSデータ（北海道中央バス）、地方創生モビリティコンソーシアム", "source": "北海道オープンデータプラットフォーム"},
    {"id": "hodap__hokkaido-express", "org": "JR北海道バス・宗谷バス・道北バス・阿寒バス・沿岸バス・北海道中央バス", "name": "都市間高速バス", "pref": 1,
     "url": "https://ckan.hoda.jp/dataset/24d1dd70-5395-4d6b-b41f-0d83e8eabdb9/resource/ccfd2358-c804-4cfe-b4fe-278c3f035c64/download/hokkaido-express_bus.zip",
     "page": "https://ckan.hoda.jp/dataset/gtfs-data", "license": HODAP,
     "credit": "公共交通GTFSデータ（都市間高速バス）、地方創生モビリティコンソーシアム", "source": "北海道オープンデータプラットフォーム"},
    # 越後交通は、データを使っていることの表示と、事業者HP（http://www.echigo-kotsu.co.jp/）へのリンクが条件
    {"id": "busvision__echigo-nagaoka", "org": "越後交通", "name": "長岡地区の路線バス", "pref": 15,
     "url": "https://bus-vision.jp/gtfs_v2/nagaoka/gtfsFeed",
     "page": "http://www.echigo-kotsu.co.jp/", "license": BY,
     "credit": "越後交通", "source": "バスビジョン オープンデータ（https://bus-vision.jp/nagaoka/view/opendataNagaoka.html）"},
    {"id": "busvision__echigo-tokiliner", "org": "越後交通", "name": "ときライナー", "pref": 15,
     "url": "https://loc.bus-vision.jp/gtfs_v2/echigokotsu/gtfsFeed",
     "page": "http://www.echigo-kotsu.co.jp/", "license": BY,
     "credit": "越後交通", "source": "バスビジョン オープンデータ（https://bus-vision.jp/nagaoka/view/opendataNagaoka.html）"},
    # 2026-12-10 追加：ODPTのカタログで CC BY 4.0／CC0 のGTFSのうち、リポジトリなどと重ならない事業者（ログインなしの公開窓口）。
    # クレジットはODPTのFAQの例（提供者名、データ名、ライセンス）。提供者名はカタログの組織名
    {"id": "odpt__kan-etsu", "org": "関越交通株式会社", "name": "関越交通バス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/Kan_etsuTransportation/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/kan_etsu_transportation_all_lines", "license": BY,
     "credit": "関越交通株式会社"},
    {"id": "odpt__gunma-bus", "org": "株式会社群馬バス", "name": "群馬バス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/GunmaBus/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/gunma_bus_all_lines", "license": BY,
     "credit": "株式会社群馬バス"},
    {"id": "odpt__gunmachuo-bus", "org": "群馬中央バス株式会社", "name": "群馬中央バス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/GunmachuoBus/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/gunmachuo_bus_all_lines", "license": BY,
     "credit": "群馬中央バス株式会社"},
    {"id": "odpt__nippon-chuo-bus", "org": "日本中央バス株式会社", "name": "日本中央バス 全線", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/NipponChuoBus/Maebashi_Area.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/nippon_chuo_bus_maebashi_area", "license": BY,
     "credit": "日本中央バス株式会社"},
    {"id": "odpt__joshin-kanko-bus", "org": "株式会社上信観光バス", "name": "上信観光バス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/JoshinKankoBus/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/joshin_kanko_bus_all_lines", "license": BY,
     "credit": "株式会社上信観光バス"},
    {"id": "odpt__joshin-hire", "org": "上信ハイヤー株式会社", "name": "上信ハイヤー", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/JoshinHire/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/joshin_hire_all_lines", "license": BY,
     "credit": "上信ハイヤー株式会社"},
    {"id": "odpt__takasaki-yoshiibus", "org": "高崎市", "name": "よしいバス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/TakasakiCity/yosiibus.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/takasaki_city_yosiibus", "license": BY,
     "credit": "高崎市"},
    {"id": "odpt__midori-city", "org": "みどり市", "name": "群馬県みどり市路線バス", "pref": 10,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/MidoriCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/midori_city_all_lines", "license": BY,
     "credit": "みどり市"},
    {"id": "odpt__aomori-city-bus", "org": "青森市企業局交通部", "name": "青森市営バス", "pref": 2,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/AomoriCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/aomori_city_all_lines", "license": BY,
     "credit": "青森市企業局交通部"},
    {"id": "odpt__aomori-city-community", "org": "青森市", "name": "青森市コミュニティバス", "pref": 2,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/UrbanDevelopment_AomoriCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/urban_development_aomori_city_all_lines", "license": BY,
     "credit": "青森市"},
    {"id": "odpt__keifuku-bus", "org": "京福バス株式会社", "name": "京福バス（路線バス）", "pref": 18,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/KeifukuBus/keifuku_rosen.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/keifuku_bus_keifuku_rosen", "license": BY,
     "credit": "京福バス株式会社"},
    {"id": "odpt__akaiwa-city", "org": "赤磐市", "name": "赤磐市広域路線バス・市民バス", "pref": 33,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/AkaiwaCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/akaiwa_city_all_lines", "license": CC0,
     "credit": "赤磐市"},
    {"id": "odpt__shodoshima-olive-bus", "org": "小豆島オリーブバス株式会社", "name": "小豆島オリーブバス", "pref": 37,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/ShodoshimaOliveBus/alllines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/shodoshima_olive_bus_alllines", "license": BY,
     "credit": "小豆島オリーブバス株式会社"},
    {"id": "odpt__miyake-vill", "org": "三宅村", "name": "三宅村営バス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/MiyakeVill/AllLine.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/miyake_vill_all_line", "license": BY,
     "credit": "三宅村"},
    {"id": "odpt__nishitokyo-hanabus", "org": "西東京市", "name": "西東京市はなバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/NishitokyoCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/nishitokyo_city_all_lines", "license": BY,
     "credit": "西東京市"},
    {"id": "odpt__machida-city", "org": "町田市", "name": "町田市コミュニティバス・市民バス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/MachidaCity/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/machida_city_all_lines", "license": CC0,
     "credit": "町田市"},
    {"id": "odpt__taito-megurin", "org": "台東区", "name": "台東区コミュニティバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/TokyoTaitoCity/megurinCCBY40.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/tokyo_taito_city_megurin_ccby40", "license": BY,
     "credit": "台東区"},
    {"id": "odpt__kokubunji-bunbus", "org": "国分寺市", "name": "国分寺市地域バス ぶんバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/KokubunjiCity/kokubunji_city_bunbus.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/kokubunji_city_kokubunji_city_bunbus", "license": BY,
     "credit": "国分寺市"},
    {"id": "odpt__higashimurayama-greenbus", "org": "東村山市", "name": "東村山市コミュニティバス グリーンバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/HigashiMurayamaCity/Alllines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/higashi_murayama_city_alllines", "license": BY,
     "credit": "東村山市"},
    {"id": "odpt__higashiyamato-chocobus", "org": "東大和市", "name": "東大和市コミュニティバス ちょこバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/HigashiyamatoCity/AllLines_CCBY4.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/higashiyamato_city_all_lines_ccby4", "license": BY,
     "credit": "東大和市"},
    {"id": "odpt__kita-kbus", "org": "日立自動車交通株式会社", "name": "北区コミュニティバス Kバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/HitachiAutomobileTransportation/KitaAllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/hitachi_automobile_transportation_kita_all_lines", "license": BY,
     "credit": "日立自動車交通株式会社"},
    {"id": "odpt__kiyose-kiyobus", "org": "清瀬市", "name": "きよバス", "pref": 13,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/KiyoseCity/KiyoBus.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/kiyose_city_kiyo_bus", "license": BY,
     "credit": "清瀬市"},
    {"id": "odpt__nagoya-srt", "org": "名古屋市", "name": "名古屋市 SRT", "pref": 23,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/NagoyaHousingCityPlanningBureau/NagoyaSRT_AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/nagoya_housing_city_planning_bureau_nagoya_srt_all_lines", "license": BY,
     "credit": "名古屋市"},
    # GTFS-RUライセンス（上の RU の注を参照）
    {"id": "odpt__shimoden-bus", "org": "下津井電鉄株式会社", "name": "下津井電鉄 路線バス", "pref": 33,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/Shimoden/Shimoden_GTFS_Static.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/shimoden_shimoden_gtfs_static", "license": RU,
     "credit": "下津井電鉄株式会社", "ru": True},
    {"id": "odpt__uno-bus", "org": "宇野自動車株式会社", "name": "宇野自動車 路線バス", "pref": 33,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/UnoBus/AllLines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/uno_bus_all_lines", "license": RU,
     "credit": "宇野自動車株式会社", "ru": True},
    {"id": "odpt__hakodate-tram", "org": "函館市企業局", "name": "函館市電", "pref": 1,
     "url": "https://api-public.odpt.org/api/v4/files/odpt/HakodateCity/Alllines.zip?date=current",
     "page": "https://ckan.odpt.org/dataset/hakodate_city_alllines", "license": RU,
     "credit": "函館市企業局", "ru": True},
]


def basic_feeds():
    """ログインが要る基本ライセンスの事業者（tools/odpt_basic_feeds.json）。トークンがなければ空"""
    if not TOKEN_FILE.exists():
        return []
    out = []
    for f in json.loads((ROOT / "tools" / "odpt_basic_feeds.json").read_text(encoding="utf-8")):
        out.append({"id": f["id"], "org": f["org"], "name": f["name"], "pref": f["pref"], "url": f["path"],
                    "page": f["page"], "license": BASIC, "credit": f["org"], "basic": True})
    return out


def with_token(url):
    tok = TOKEN_FILE.read_text(encoding="utf-8-sig").strip()
    return url + ("&" if "?" in url else "?") + "acl:consumerKey=" + tok


def download(url):
    try:
        return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=180).read()
    except urllib.error.URLError as e:
        if "CERTIFICATE_VERIFY_FAILED" not in str(e):
            raise
        # HODaP は古い中間証明書も送ってくるため、Python だけ検証に失敗する（サーバー証明書は有効）。
        # 証明書の検証をする curl で取り直す
        return subprocess.run(["curl", "-sSfL", "--max-time", "180", "-A", "Mozilla/5.0", url],
                              check=True, capture_output=True).stdout


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    catalog = []
    for f in FEEDS + basic_feeds():
        entry = {"id": f["id"], "org": f["org"], "name": f["name"], "pref": f["pref"],
                 "license": f["license"][0], "licenseUrl": f["license"][1], "page": f["page"], "url": f["url"],
                 "credit": f["credit"], "source": f.get("source", "公共交通オープンデータセンター")}
        if f.get("ru"):
            entry["ru"] = True
        if f.get("basic"):
            entry["basic"] = True
        try:
            body = download(with_token(f["url"]) if f.get("basic") else f["url"])
            d = OUT / f["id"]
            d.mkdir(exist_ok=True)
            for p in d.glob("*.txt"):
                p.unlink()
            with zipfile.ZipFile(io.BytesIO(body)) as z:
                for n in z.namelist():
                    if n.endswith(".txt"):
                        (d / Path(n).name).write_bytes(z.read(n))
            print("取得", f["id"], len(body))
        except Exception as e:  # noqa: BLE001
            msg = f"{type(e).__name__}: {getattr(e, 'code', '')}"  # トークン入りのURLを残さない
            entry["error"] = msg
            print("失敗", f["id"], msg)
        catalog.append(entry)
    (OUT / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
