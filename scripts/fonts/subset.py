#!/usr/bin/env python3
"""M PLUS Rounded 1c を、サイトで使う文字だけに切り出して woff2 にする。

  python3 scripts/fonts/subset.py          # 元の ttf を取得 → 切り出し → frontend/assets/fonts/ に出力
  python3 scripts/fonts/subset.py --check  # 書体に入っていない文字があれば表示して終了コード 1

必要: pip install fonttools brotli
"""
import hashlib
import sys
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"
SRC_DIR = ROOT / "scripts" / "fonts" / "src"
OUT_DIR = FRONTEND / "assets" / "fonts"

# google/fonts のコミットで固定する（元ファイルが変わっても同じ結果になるように）
COMMIT = "97b86ff6f36da243cc5de16185f9e82eebec2970"
BASE_URL = f"https://raw.githubusercontent.com/google/fonts/{COMMIT}/ofl/mplusrounded1c/"

# (元の ttf, sha256, 出力の woff2)
FONTS = [
    ("MPLUSRounded1c-Medium.ttf",
     "8c4bf1b2b3ec7eb1956b0603197a95dafa5981e4b17053f7948d149ecc37972d",
     "mplus-rounded-1c-500.woff2"),
    ("MPLUSRounded1c-ExtraBold.ttf",
     "990f04475a93ef0c7a3fadbaa3307d449172c75ca7c0f9bd754c614b93190e15",
     "mplus-rounded-1c-800.woff2"),
]


def used_chars() -> set[str]:
    """frontend/ の html・js・css に出てくる全ての文字 + ASCII の印字可能文字（制御文字は除く）。"""
    files = list(FRONTEND.glob("*.html")) + list(FRONTEND.glob("js/**/*.js")) + list(FRONTEND.glob("css/*.css"))
    chars: set[str] = set()
    for f in files:
        chars.update(f.read_text(encoding="utf-8"))
    chars.update(chr(c) for c in range(0x20, 0x7F))
    return {c for c in chars if c.isprintable() or c == "　"}


def ensure_source(name: str, sha256: str) -> Path:
    SRC_DIR.mkdir(parents=True, exist_ok=True)
    path = SRC_DIR / name
    if not path.exists():
        print(f"取得: {name}")
        with urllib.request.urlopen(BASE_URL + name) as r:
            path.write_bytes(r.read())
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    if actual != sha256:
        sys.exit(f"sha256 が違う: {name}\n  期待 {sha256}\n  実際 {actual}")
    return path


def cmap_of(path: Path) -> set[int]:
    font = TTFont(path)
    try:
        return set(font.getBestCmap())
    finally:
        font.close()


def build() -> None:
    chars = used_chars()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, sha256, out_name in FONTS:
        src = ensure_source(name, sha256)
        # 元の書体に無い文字（絵文字など）は切り出しても入らないので除く
        have = cmap_of(src)
        text = "".join(sorted(c for c in chars if ord(c) in have))
        options = subset.Options()
        options.flavor = "woff2"
        options.layout_features = ["*"]
        options.name_IDs = ["*"]  # 著作権の表示のため name テーブルは残す
        options.notdef_outline = True
        font = subset.load_font(str(src), options)
        subsetter = subset.Subsetter(options)
        subsetter.populate(text=text)
        subsetter.subset(font)
        out = OUT_DIR / out_name
        subset.save_font(font, str(out), options)
        font.close()
        print(f"{out.relative_to(ROOT)}: {out.stat().st_size / 1024:.1f} KB（{len(text)} 文字）")


def check() -> int:
    chars = used_chars()
    # 元の書体に無い文字（絵文字など）は対象外（端末の書体で出るのが正しい）
    failed = False
    missing_files = [o for _, _, o in FONTS if not (OUT_DIR / o).exists()]
    if missing_files:
        print("woff2 が無い: " + ", ".join(missing_files))
        return 1
    for name, sha256, out_name in FONTS:
        have_src = cmap_of(ensure_source(name, sha256))
        have_out = cmap_of(OUT_DIR / out_name)
        lacking = sorted(c for c in chars if ord(c) in have_src and ord(c) not in have_out)
        if lacking:
            print(f"{out_name} に足りない文字 {len(lacking)} 個:")
            for c in lacking:
                print(f"  {c}  U+{ord(c):04X}")
            failed = True
    if failed:
        print("scripts/fonts/subset.py を実行して作り直してください")
        return 1
    print("OK: 使う文字は全て入っている")
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        sys.exit(check())
    if len(sys.argv) > 1:
        sys.exit("使い方: subset.py [--check]")
    build()
