"""公開してよいファイルだけを、別のフォルダに写す（GitHub に Public で置くとき用）。

git に記録されているファイルから、応募の作戦や作業の記録など内部の文書を除いて写し、
個人の情報や手元のパスが残っていないかを調べる。
使い方: python -I tools/export_public.py 写し先のフォルダ
"""
import os, re, shutil, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 公開しないもの（内部の文書・控え・調べものの途中）
EXCLUDE = [
    r'^開発メモ\.md$', r'^応募', r'^提出物', r'^ヒアリング', r'^過去受賞作', r'^要項メモ', r'^検証メモ', r'^解説メモ',
    r'^紹介動画', r'^控え/', r'^資料/', r'\.pyc$', r'^tools/video/',
    # 非公開にした別のサイトだけで使うもの
    r'^web/(app\.js|check\.html|credits\.html|gaps\.html|index\.html|karte\.html|karte\.js|report\.js|tour\.js)$',
    r'^web/data/(national|shops|support)\.json$', r'^web/data/LICENSE\.txt$', r'^worker/', r'^wrangler\.jsonc$',
    r'^tools/(karte\.mjs|karte_resum\.mjs|national\.py|update_all\.py|fetch_estat_shops\.py|build_p04_tiles\.mjs|check_support\.py)$',
    r'^\.github/workflows/check-support\.yml$',
]
# 写したあとに残っていてはいけない文字（手元のパスなど）
FORBID = [r'ユ[ー]ザー', r'了[承]', r'C:[/\\]Users', r'[A-Z]:[/\\]すばら', r'@gmail\.com', r'discord(app)?\.com/api/webhooks/\d', r'acl:consumerKey=[0-9a-f]{16,}']


def main():
    if len(sys.argv) < 2:
        sys.exit('写し先のフォルダを指定してください')
    out = os.path.abspath(sys.argv[1])
    if os.path.splitdrive(out)[0].lower() == os.path.splitdrive(ROOT)[0].lower() and os.path.commonpath([out, ROOT]) == ROOT:
        sys.exit('写し先は、このフォルダの外にしてください')
    files = subprocess.run(['git', '-c', 'core.quotepath=false', 'ls-files'], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', check=True).stdout.splitlines()
    keep = [f for f in files if not any(re.search(p, f) for p in EXCLUDE)]
    bad = []
    for f in keep:
        dst = os.path.join(out, f)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(os.path.join(ROOT, f), dst)
        try:
            text = open(dst, encoding='utf-8').read()
        except (UnicodeDecodeError, IsADirectoryError):
            continue
        for p in FORBID:
            if re.search(p, text):
                bad.append((f, p))
    print(f'写したファイル {len(keep)} / git のファイル {len(files)}（除いたもの {len(files) - len(keep)}）')
    for f, p in bad:
        print('要確認:', f, p)
    if not bad:
        print('個人の情報・手元のパス・秘密の値は見つかりませんでした')


if __name__ == '__main__':
    main()
