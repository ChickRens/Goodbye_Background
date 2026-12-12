# キーウィの例・ファビコンの書き出し

トップページの「切り抜く前」の例（写真・動画）と、ファビコン一式を書き出すスクリプト。
リポジトリ直下で `node scripts/kiwi/render.mjs <モード>` と動かす。

## 必要なもの

- Node.js
- Playwright と Chromium（`playwright` を `NODE_PATH` から読む。`npx playwright install chromium`）
- ffmpeg（`video` で使う）
- ImageMagick の `convert`（`favicon` で `favicon.ico` を作るのに使う）

## モード

| コマンド | 書き出すもの |
|---|---|
| `node scripts/kiwi/render.mjs photo` | `frontend/assets/kiwi-example-before.png`（1200×900。森に立つキーウィ） |
| `node scripts/kiwi/render.mjs video` | `frontend/assets/kiwi-example-before.mp4`（1280×720・30fps・5 秒 150 コマ・H.264・yuv420p・faststart。約 170KB） |
| `node scripts/kiwi/render.mjs favicon` | `frontend/favicon.ico`、`frontend/assets/favicon-{48,192}.png`、`apple-touch-icon.png`、`frontend/video-favicon.png` |

- 自分で静的サーバーを立て、ブラウザのページで `frontend/js/kiwi.js`（キーウィ）と `scripts/kiwi/forest.js`（森）を import して描く。
- 乱数は種を固定した自前のものだけ使うので、同じコマンドは同じ絵を書き出す（動画は全コマの PNG がバイト単位で同じ。MP4 も同じ）。
- 動画は、キーウィが体の中心を画面の左端に置いた状態から始まり（体の前半分・頭・くちばしが見える）、等速で走って最後のコマでしっぽまで右端の外に出る。
  サイズは約 2MB 以下にする（超えたら `render.mjs` の `-crf` を上げる）。
- `KIWI_FRAME_HASHES=<ファイル>` を付けると、動画の全コマの PNG の sha256 をそのファイルに書く（再現性の確認用）。

## 「切り抜いた後」はここでは作らない

`kiwi-example-after.webp` と `kiwi-example-after.mp4` は、オーナーが本番のアプリで「切り抜く前」の例を実際に切り抜いて作る。手で作らない・直さない。

- 写真: `kiwi-example-before.png` をアプリに入れて切り抜き、保存した WebP を使う。
- 動画: `kiwi-example-before.mp4` をアプリに入れ、範囲は動画全体（0 秒から最後まで）にする。
  開始フレームは、キーウィが左端に見えている 1 コマ目付近で点を打つ（最初のコマに被写体が見つからないと、アプリは動画を送らない）。
