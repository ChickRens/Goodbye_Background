# 書体（M PLUS Rounded 1c）の切り出し

- 使い方: `pip install fonttools brotli` のあと `python3 scripts/fonts/subset.py`（`frontend/assets/fonts/` に woff2 を作る）。`--check` は書体に入っていない文字があれば表示して終了コード 1。
- いつ実行するか: `frontend/` の html・js・css の文言を変えたら、まず `--check`。失敗したら引数なしで作り直して、woff2 を一緒にコミットする（新しい文字だけ端末の書体で出て混ざるのを防ぐ）。
- 元ファイル: google/fonts のコミット `97b86ff6f36da243cc5de16185f9e82eebec2970` の `ofl/mplusrounded1c/`（Medium=500・ExtraBold=800）。sha256 を照合して取得し、`scripts/fonts/src/`（git 管理外）に置く。ライセンスは `frontend/assets/fonts/OFL.txt`。
