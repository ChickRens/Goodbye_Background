# Goodbye Background フロントエンド (Vanilla JS)

ビルド不要。このフォルダを丸ごと静的配信するだけで動く。`fetch` を使うため、
バックエンド(Axum)と同一オリジンで配信すること。

## ページ構成

- `index.html` … ホーム画面。ここが入口。最初の画面は見出し・短い説明・スマホから飛び出すキーウィの演出・大きい選択エリアだけで、
  写真を選ぶ(またはドロップする)とアプリ画面へ、動画を選ぶと動画の画面へそのまま移る。
- `app.html` … アプリ本体（Upload → Infer → Edit → Save の実際の編集画面）。
- `video.html` … 動画の切り抜き（10 秒まで・1日3回まで）。ホームで動画を選んだとき、またはヘッダーの
  「写真｜動画」の切り替えから遷移する。favicon は `video-favicon.png`。流れは後述「動画の切り抜き（video.html）」。
- ホーム・`app.html`・`video.html`・`privacy.html` のヘッダーには、共通の「写真｜動画」の切り替え（`css/kind-switch.css`）を置く。
  今いる画面のリンクに `aria-current="page"` を付ける（`app.html` は写真、`video.html` は動画）。幅 500px 以下では
  「お問い合わせ」を封筒のアイコンだけにして、ロゴ・切り替えと1行に収める（320px まで）。
- `privacy.html` … プライバシーポリシー。

## ファイル構成

```
index.html   ホーム画面
app.html     アプリ本体
privacy.html プライバシーポリシー
css/
  tokens.css           サイト全体のカラーパレット（青ベース）・書体（@font-face と --font-body）・ボタンの縁と角丸。色を変えるときはここだけ触る
  checker-colors.css   市松模様専用の2色
  style.css            アプリ本体(app.html)のレイアウト・コンポーネントのスタイル
  site.css             ホーム画面(index.html)とプライバシーポリシー(privacy.html)のスタイル
  video.css            動画の切り抜きページ(video.html)専用のスタイル（style.css の後に読む）
  kiwi.css             キーウィ（マスコット）の置き場の共通の見た目（後述「キーウィ」）
  kind-switch.css      ヘッダーの「写真｜動画」の切り替えと、お問い合わせのリンク（全ページ共通）
js/
  app.js       アプリ本体のエントリーポイント。strip.jsとeditor.jsを束ねるだけ
               （strip で選ばれた画像 → onSelect → editor.open、という一方向の配線）
  store.js     状態管理（pub/sub）
  api.js       バックエンドとの通信
  id.js        UI用ローカルIDの生成（リロードで消えてよい、画面内の区別用）
  client-id.js ユーザー識別用 client-id（UUID）の発行と保持（リロードしても不変）
  photo-upload.js  写真のアップロード（大きな写真は縮小版を先に送り、元の写真を裏で送る。後述）
  try-usage.js お試し画像がどのくらい使われたかの記録（POST /track-experiment。docs/ab-tests.md）
  strip.js     上部の小さい画像ストリップ（アップロード受付・選択切り替え）
  editor.js    単一の大きな編集画面（ポイント編集・undo/redo・保存）
  canvas.js    canvas描画（画像・市松模様・ポイントマーカー）
  toast.js     エラー等の通知カード
  save-file.js 受け取ったファイルを端末に保存する（写真の保存・動画のダウンロード）。終わったときのトーストの文もここ
  home.js      ホーム画面(index.html)の選択エリア（写真 → app.html / 動画 → video.html。handoff.js に保存して移動）と、切り抜きの例の動画
  kiwi.js      キーウィ（マスコット）の絵と走り。ホーム・ロード中・動画の書き出しのメーターで使う（後述「キーウィ」）
  popout.js    トップの演出（スマホに映った森の写真からキーウィだけが切り抜かれて飛び出す。後述「ホーム画面の見た目」）。時刻 → 段階・跳ぶ道筋・スマホの絵は純粋関数、`mountPopout` だけが DOM を触る
  forest.js    森の絵（`forestSvg`）。演出のスマホの画面と、例の画像の書き出し（scripts/kiwi/render.mjs）が同じ絵を使う
  kiwi_selftest.html  kiwi.js の自己テスト（selftest.html と同じ形。ブラウザで開いて確かめる）
  handoff.js   ホーム画面で選んだ写真・動画を、それぞれの画面へ渡すための一時置き場（IndexedDB）
  persist.js   リロードしても写真と編集状態を残す（IndexedDB。後述）
  video/       動画の切り抜きページ(video.html)専用（後述「動画の切り抜き」）
    page.js      エントリーポイント。画面の流れと送信ボタンの有効/無効
    range.js     範囲の丸め込み(clampRange)・開始位置のフレームの切り出し(captureFrame)
    preview.js   開始フレームのプレビュー（/video-jobs/{id}/preview-frame・/preview。本番と同じ SAM2.1 small）と toNormalized・applyMaskAlpha
    download.js  できあがった動画をページの中に全部受け取る（終わってからトーストを出すため）
    upload.js    署名付き URL への PUT（XMLHttpRequest で進捗を出す。{ promise, abort } を返す）
    trim.js      選んだ範囲だけの MP4 / MOV を作る（再エンコードしない。moov を書き直し、中身は元の File の slice）・toJobTime
    job.js       ジョブの状態のポーリング(pollJob)
    messages.js  失敗コード・状態・エラーコード → 日本語の文言
    selftest.html 純粋な関数(clampRange / toNormalized / applyMaskAlpha)の自己テスト。ブラウザで開いて確かめる
assets/        画像・書体（git で管理。動画はキーウィの例だけ置く: kiwi-example-*.mp4・1 本 2MB まで）
  fonts/ … 書体 M PLUS Rounded 1c の woff2（500・800 の 2 本）と OFL.txt。作り方は後述「書体」
  info.svg / warning.svg / danger.svg / success.svg / X.svg … トースト用アイコン
  kiwi-example-before.png / kiwi-example-after.webp … ホーム画面の「写真」の切り抜きの例（1200×900）。
    before は scripts/kiwi/render.mjs で書き出した森の中のキーウィ。after はそれを本番のアプリで切り抜いて保存した
    透過 WebP（手で加工しない）。枠は 4:3
  try-pottery.jpg … トップの「お試し画像で始める」で開く写真（2000×1500。真ん中の花びんを 1 回タップすると抜ける）。
    CC0（Igor Ovsyannykov、Wikimedia Commons の「Handmade Terracotta Ceramics (Unsplash).jpg」）。クレジット表記は要らない
  try-pottery-thumb.webp … そのボタンの小さい絵（96×96）。上の写真の (670, 400) から 660px 四方を縮めたもの
  kiwi-example-before.mp4 / kiwi-example-after.mp4 … ホーム画面の「動画」の切り抜きの例（切り抜き前と、
    本番のアプリで全体の範囲を切り抜いて背景を単色にした結果）。音声なし・5 秒の H.264 MP4。枠は 16:9
    （別の比の動画にするなら site.css の .example-video-frame の aspect-ratio を変える）。
    再生できないときは、home.js が動画の例をまるごと隠す（写真の例だけが残る）
  kiwi-example-before-poster.webp / kiwi-example-after-poster.webp … 上の 2 本の 1.5 秒目のコマ（720px 幅・手で加工しない）。
    読み込み中と「動きを減らす」設定の止め絵（`poster`）。動画を差し替えたら ffmpeg で同じ秒のコマを書き出し直す
```

## 更新時のキャッシュ対策（`?v=` の版番号）

CSS・JS は `css/site.css?v=1.16.1` のように版番号付きで読み込んでいる（HTML の `<link>` / `<script>` と、
JS どうしの `import` のすべて）。ブラウザが古い CSS/JS を使い続けて、新旧のファイルが混ざった状態で
表示されるのを防ぐため。**CSS や JS を変更して配信し直すときは、全ファイルの `?v=` を同じ新しい番号に
置き換えること**（例: `grep -rl "?v=1.16.1" . | xargs sed -i 's/?v=1.16.1/?v=1.16.2/g'`）。
JS の `import` で番号がそろっていないと、同じファイルが別物として2回読み込まれるので必ず全部そろえる。

## 書体（丸ゴシック）

全ページの書体は M PLUS Rounded 1c（OFL）。見出し・ボタン・太字は 800、本文は 500。
`@font-face` と `--font-body` は全ページが読む `css/tokens.css` にあり、`font-display: swap`。外部サービスからは読み込まず、
`assets/fonts/mplus-rounded-1c-{500,800}.woff2` を自前で置く（4 つの HTML に `<link rel="preload">` もある）。

- woff2 は**サイトで使う文字だけ**を切り出してある（1 本 120〜130KB 前後。500 が約 123KB、800 が約 133KB）。作るのは `scripts/fonts/subset.py`
  （`pip install fonttools brotli`。元の ttf は初回に google/fonts の固定コミットから取得し、`scripts/fonts/src/`（git 管理外）に置く）。
- **`frontend/` の html・js・css の文言を変えたら**: `python3 scripts/fonts/subset.py` で作り直し、
  `python3 scripts/fonts/subset.py --check` で足りない文字が無いか確かめる（あれば終了コード 1）。woff2 も一緒にコミットする。
  CSS のコメントも切り出しの対象の文字になる。この README は対象外
- 切り出しに無い文字は、端末の書体（`--font-body` の後ろの `system-ui` など）で出る。新しい文字だけ書体が混ざって見えるので、作り直しを忘れない
- 太さは 500 と 800 の 2 つだけ。600・700 は 800 で、400 は 500 で出る

## 縮小版を先に送る（js/photo-upload.js）

タップできるまでの待ち時間を短くするため、大きな写真（1MB 以上・長辺 2048px 超の JPEG / PNG / WebP）は 2 回に分けて送る。

1. ブラウザで長辺 2048px の JPEG に縮小し、`/upload?reduced=true` で送る。終わればすぐ編集できる
2. 元のファイルを `/upload-original` で裏で 1 枚ずつ送る。送れるまで `session.originalPending` が true
3. 保存（`editor.js` の `runSave`）は、送り終わるのを待ってから `/save` を呼ぶ。保存される画像は今までどおり元の解像度

- 裏での送信が通信の問題で失敗しても、その場では知らせず保存のときに送り直す。サーバーが受け付けないとき（400 など）はトーストで知らせる
- サーバーが断る写真（10MB 超・8000px 超・HEIC など）と、透明な部分がある画像は縮小せず、今までどおり元のファイルを最初に送る
- リロードしたときに `originalPending` のままなら、裏で送り直す（`app.js`）
- 確かめ: `node frontend/js/photo-upload_selftest.mjs`

## リロードしても写真を消さない（js/persist.js）

選んだ写真と編集の状態を、ブラウザ内の IndexedDB（`gb-sessions`）に保存し、`app.html` を開いたときに復元する。

- **保存するもの**: 元の写真ファイル（最初に1回だけ書く）と、`session_id` / `image_id` / タップした点 / 元に戻した点 /
  状態 / `touchedAt`（最後にサーバーで編集状態を触った時刻）、開いていた写真。`store` の変化を見て、
  変わった写真だけを 300ms まとめてから書く。アップロードに失敗した写真は保存しない。
- **サーバー側の期限（10分）との関係**: サーバーは「最後にアクセスしてから10分」で画像と編集状態を消す
  （`src/config.rs` の `TTL_SEC`）。編集状態と元画像の寿命が延びるのは upload / segment / undo / redo / save なので、
  その時刻を `touchedAt` に記録し、復元時に10分（30秒の余裕を引く）を過ぎていたら `expired` にする。
  `get-preview` は表示用のプレビューの寿命しか延ばさないので `touchedAt` は更新しない。
  **`TTL_SEC` を変えたら `persist.js` の `SERVER_TTL_MS` も合わせること。**
- **期限内の写真**: タップした点・元に戻す履歴も含めてそのまま復元し、続きから編集できる。
- **期限切れの写真**（サムネイルの点が灰色）: 開いたときに、保存しておいた元ファイルで自動的に送り直す
  （`editor.js` の `reupload`）。サーバーの編集状態は消えているので、点と履歴はリセットされ、トーストで知らせる。
  一度に全部送り直すとサーバーに負荷がかかるので、送り直すのは開いた写真だけ。
- **期限内のはずなのに消えていた場合**（サーバーの再起動など）: `get-preview` / `segment` / `undo` / `redo` / `save` が
  404 を返したら期限切れとみなし、同じように送り直す。編集中の操作が失敗した場合は「もう一度タップしてください」と伝える。
- **ブラウザ内の写真の削除**: 最後に編集してから24時間（`KEEP_MS`）を過ぎた写真は、次に開いたときに消す。
  プライバシーポリシーの「5. ブラウザに保存するデータ」にもこの内容を書いている。
- IndexedDB が使えない環境では何も保存しない（今までどおりリロードで消えるだけで、編集は普通にできる）。
- 「残す／消す」のモードは保存しない（リロード後は「残す」から始まる）。

## ダークモード

端末の設定（`prefers-color-scheme: dark`）に合わせて自動で切り替わる。仕組みは `css/tokens.css` と
`css/checker-colors.css` の末尾の `@media` で**色の変数だけ**を差し替えているだけなので、
部品のCSSに色を直接書かないこと（直接書いた色はダークモードで浮く）。

- トーストは明るい状態色の上に濃い文字（`--card-text`）を乗せる作りなので、ダークモードでも同じ見た目のまま。
  閉じるボタン（✕）も `--card-text` を明示している（指定しないとブラウザ既定のボタン文字色になり、
  ダークモードでは白くなって見えなくなる）。
- キャンバスの市松模様と印の色は `js/canvas.js` が変数から読んでキャッシュしている。
  編集中に端末の設定が切り替わったら、キャッシュを捨てて描き直す。
- 各HTMLの `<meta name="color-scheme" content="light dark">` で、スクロールバーなどブラウザの部品も暗くなる。

## 配色（css/tokens.css）

Duolingo と同じく「主役の色は 1 つ、塗るのはボタンと選択中だけ」にしてある（2026-12-16 のオーナーの依頼で変更。
それまでは地・点線の枠・ボタンが全部同じ明るい水色で、押す所が目立たなかった）。
地は色相 205 の白に近い色、選択エリアの面は白（`--surface`）、点線の枠はグレー（`--border`）で、色は付けない。
色の値は `tokens.css` の変数だけで持ち、部品の CSS には色を直接書かない（ダークモードの差し替えと同じ決まり）。

- **塗り**（ボタン・選択中・`accent-color`）は `--blue`（濃い青。ライト・ダーク共通）。上に乗せる文字は `--on-blue`（白・太字。4.66:1）。
  地・枠・点線の枠には `--blue` を使わない（ホバー・ドラッグ中の枠だけ `--blue` にして、面を `--blue-soft` にする）
- **文字として水色**を使うところ（リンク・ラベル・手順の番号）は `--accent-text`。明るい水色の文字は白地で読めないため、
  ライトは濃い水色、ダークは `--blue` と同じ明るさにしている。ホバーは `--accent-text-hover`（`--blue-hover` は明るすぎて文字に使えない）。キーボードのフォーカス枠と選択中の枠は `--focus-ring`（明るい水色の枠は白地で 1.6:1 しかなく見えないため、ライトは `--accent-text` と同じ濃さ。ダークは `--blue`）
- 文字と地の組み合わせは全部 4.5:1 以上になるように決める。届かない値は色相と彩度を保ったまま明るさだけ動かす
- **ボタンの立体**: 塗りのボタンの下の縁は `--blue-edge`（`--blue` より暗い青）、白い面・枠だけのボタンの縁は `--surface-edge`、
  角丸は `--radius-button`（16px）。縁は `box-shadow: 0 4px 0` で作り、押すと縁の分だけ沈む（沈む動きは `prefers-reduced-motion: no-preference` の中だけ）。
  対象は `.btn` / `.start-zone-title` / `.primary-btn` / `.ghost-btn` / `.icon-btn`（`.history-btn` を除く）/ 動画の `.vselect-title`。
  `.history-btn` と `.mode-btn` は立体にしない。無効のボタンには縁を付けない。縁は飾りなので `scripts/contrast.mjs` の組み合わせには入れない
- **編集画面の区切り**（2027-01-01 のオーナーの依頼。1px の直線をやめた）: `app.html` / `video.html` は、面（`--surface`）と面の間を
  `--panel-gap`（8px）空けて、後ろの `--ground` を太い線に見せる。線は 1 色で、グラデーションは付けない。
  - 編集する所（写真・フレーム）と、編集のボタン（`.edit-bottom-bar` / `.vtools`）、写真の一覧（`.strip-wrap`）は **1 つの面**にして、線を入れない
  - ヘッダーは `--surface` のまま。下の線はヘッダーの `border-bottom`（スクロールしても残る）
  - **画面の端には線も丸みも付けない**。丸いのは、面どうしが画面の内側で向き合う角（PC の動画の画面だけ。`--radius-panel`）。
    スマホと写真の画面は、面が左右の端まで届くので全部四角
  - スマホの下に固定したボタンの帯の上には線を入れず、隠れていく文字だけを短くぼかす
  - 面の下に太いふちは付けない（ボタンと同じ形になり、押せると思われるため）。`--ground` の上に文字は置かない
- 配色を変えたら `node scripts/contrast.mjs` を実行する。ライトとダークの文字と地の組み合わせを確かめ、4.5:1 未満があれば終了コード 1 で止まる

## 画面構成と基本フロー

`app.html` は1画面構成。画面上部に**画像の追加エリア**、その下に
**1枚だけの大きな編集エリア**（`editor.js`）がある。

追加エリアは状態によって見た目が変わる（どちらも `strip.js` が管理）。

- **画像が1枚も無い間**: 大きいドロップゾーン（`#dropzone`）を表示する。
  タップでファイル選択、ドラッグ＆ドロップにも対応。
- **画像が1枚でもあれば**: 小さい横スクロールのストリップ（`#strip-wrap`）に
  切り替わる。先頭の「＋」タイルから追加を続けられる（複数選択・ドラッグ＆
  ドロップ可）。サムネイルをクリックすると、その画像が下の編集エリアに読み込まれる。
- 写真を追加するたびに、いちばん新しく追加した写真が自動で編集エリアに表示される
  （2回目以降の追加でも。詳しくは「画像の追加エリア」の節）。
- PC: 写真があふれたときだけ、ストリップの両端に矢印ボタンが出て、クリックでスクロールする。
- スマホ（タッチ操作）: 矢印ボタンは非表示（`@media (pointer: coarse)`）。
  ストリップ自体が横スクロールできるので、直接スワイプする。

「複数枚を同時に編集できる」という点について: **画面に表示されるのは常に
1枚だけ**だが、ストリップで別の画像に切り替えても、切り替え前の画像の
処理（セグメンテーション等）が裏で進行中であれば中断されずそのまま完了する。
`session.busy` ロック（後述）が画像ごとに独立しているため、裏側では複数画像の
処理が並行して進んでいても構わない設計になっている。

「Upload → Infer → Edit → Save」のうち、Infer は初回のポイント追加時に自動発火し、
以降ポイントを追加/undo/redoするたびに再実行される。ボタンを分けず1つの流れにしている。

## 状態管理（js/store.js）

セッションは `localId`（クライアント生成のID）をキーにしたMapで持つ。
「いま開いている画像」は `store.activeLocalId` だけが持つ（strip.js が `setActive` で書き込み、
描画にも使う）。editor.js は非同期の取り違え防止のため、別に `currentLocalId` を持つ。

**なぜ `image_id` ではなく `localId` をキーにするか**: アップロード完了
（＝サーバーが `image_id`/`session_id` を発行する）前から、ストリップに
サムネイルを表示したい。サーバーIDが来るまでキーが存在しない状態を避けるため、
ファイル選択の瞬間にクライアント側でIDを払い出す。`sessionId`/`imageId` は
`/upload` のレスポンスが来た時点で埋める。

セッションが持つ主なフィールド:

| フィールド | 役割 |
|---|---|
| `localId` | UI上のキー。ローカル生成、サーバーとは無関係 |
| `sessionId` | 編集セッションのハンドル。`segment`/`undo`/`redo`/`save` が使う |
| `originalPending` | 縮小版だけ送ってあり、元の写真をまだ送れていないか（`js/photo-upload.js`） |
| `imageId` | 表示すべきスナップショットのポインタ。`get-preview` が使う |
| `points` | マーカー表示用のローカルなポイント履歴（後述の注意点あり） |
| `redoStack` | undoで取り除いた点。redoで戻すための一時退避 |
| `busy` | 変更系リクエストの直列化ロック（後述）。**画像ごとに独立** |
| `thumbUrl` | ストリップのサムネイル・元画像表示用。アップロードした`File`のBlob URL |
| `fullUrl` | 編集エリア用。`get-preview`の結果 |

`js/editor.js` は画面に1つしか無い共有のcanvas・ツールバーを、ストリップで
選ばれた画像に応じて使い回す（`currentLocalId` で「今どの画像を表示しているか」
を保持する）。非同期処理（segment/undo/redo/save）の結果を反映する際は、
必ず「呼び出し時点の `localId`」と、応答が返ってきた時点の `currentLocalId`
が一致するかを確認してからcanvasに描画する。一致しなければ、ユーザーは
既に別画像に切り替えているので描画を破棄する。これをしないと、A画像の
処理結果がB画像に切り替えた後の画面に紛れ込むレースコンディションが起きる。

## API契約（js/api.js）

`image_id` はスナップショットのポインタで、`segment`/`undo`/`redo` のたびに
新しい `image_id` が発行される。実質的にversionの役割を果たす。
`session_id` は編集セッションそのものを指すハンドルで、`segment`/`undo`/`redo`/
`save` はすべてこれで対象を特定する。

| メソッド | パス | リクエスト | レスポンス |
|---|---|---|---|
| POST | `/upload` | `multipart/form-data`, フィールド名 `file` | `{ session_id, image_id }` |
| POST | `/upload?reduced=true` | 同上（ブラウザで縮小した画像） | 同上 |
| POST | `/upload-original?session_id=…` | `multipart/form-data`, `file`（縮小する前の元のファイル） | 204 |
| POST | `/get-preview` | `{ image_id }` | `image/png` バイナリ |
| POST | `/segment` | `{ session_id, x, y, is_foreground }` | `{ image_id }` |
| POST | `/undo` | `{ session_id }` | `{ image_id }` |
| POST | `/redo` | `{ session_id }` | `{ image_id }` |
| POST | `/save` | `{ session_id, background }`（`transparent` / `white`） | `{ image_id }`（フル画質版の実体ID） |
| POST | `/get-completed` | `{ image_id }` | バイナリ（保存用フル画質画像。透明は `image/webp`、白は `image/jpeg`） |

**全リクエスト共通のheader `client-id`**: 上のすべてのリクエストに、
`client-id: <UUID>` ヘッダーを付ける（`api.js` の `buildHeaders`）。

- `client-id` は**ユーザーを識別するUUID**。1画像(1セッション)ごとではなく、
  **1ユーザー(=1ブラウザ)につき1つ**で、画像を何枚アップロードしても変わらない。
- 初回アクセス時に1度だけ発行して `localStorage`（キー
  `goodbye-background:client-id`）に保存する（`js/client-id.js`）。**リロードしても
  再発行しない**。同じブラウザの別タブでも同じ値になる。
- 値が変わるのは、ブラウザのサイトデータ（localStorage）を消したとき、別のブラウザ・
  端末から使ったとき、プライベートブラウズ等で localStorage が使えないとき
  （この場合はページを開いている間だけ同じ値）。
- 保存値がUUIDの形式でなければ、新しく発行して上書きする（壊れた値をサーバーに送らない）。
- `localId`（`js/id.js`、UI内のセッション区別用）とは別物。混同しないこと。
- `crypto.randomUUID()` が無い環境（LAN内のhttp配信＋iPhone Safari）でも、
  `getRandomValues` からUUID v4を組み立てるので動く。
- `/upload` は `multipart/form-data` なので `Content-Type` は指定せず、ブラウザに
  boundary 付きで決めさせている（`client-id` だけを付ける）。
- フロントを別ホストで配信する場合（`BASE_URL` を設定する場合）は、`client-id` が
  カスタムヘッダーなのでプリフライトが走る。バックエンドのCORS設定で
  `Access-Control-Allow-Headers` に `client-id` を含めること。

補足:

- `/segment` の `x`, `y` は整数（Rust側 `u16` 相当）。canvas上の座標計算は
  浮動小数点になるため、送信前に `Math.round` している。
- `/segment` は**1回の呼び出しにつき1点だけ**送る。累積したpoints配列は
  送らない（累積の管理はサーバー側が `session_id` に紐づけて持っている前提）。
- `/get-completed` は本来は参照系なのでGETが自然だが、`image_id` をJSONボディで
  渡す要件があるためPOSTにしている。**GETリクエストにJSONボディを持たせることは
  fetch APIの仕様上できない**（`TypeError: Request with GET/HEAD method cannot
  have body` で落ちる）ため、ここはPOST一択。
- `undo`/`redo` は `image_id` だけを返し、ポイント一覧は返さない。そのため
  マーカー表示用の `points` 配列はクライアント側で「1回のundo = 直前に
  追加した1点を取り除く」「1回のredo = それを戻す」という前提でベストエフォート
  同期している（`editor.js` の `popLastPoint` / `restoreLastPoint`）。この前提が
  崩れる場合（例: undoが複数点まとめて戻る等）はマーカーの見た目だけがズレ得るが、
  実際に表示される画像は毎回 `get-preview` で取得し直すので常に正しい。

### エラーレスポンスの`code`

バックエンドのエラーレスポンスJSONには一意のエラーコード `code` が入っている。
`api.js` の `throwApiError` がこれを読み取り、`console.error` に
`code=XXX (HTTP status)` の形で出力しつつ、投げる `Error` オブジェクトの
`err.code` にも格納する。呼び出し側（`editor.js`/`strip.js`）はこれを
トースト表示（後述）に渡している。

### 直列化について（`session.busy`）

`image_id` が実質versionの役割を果たすとはいえ、複数の変更系リクエスト
(`segment`/`undo`/`redo`/`save`)を同時に飛ばした場合、「どちらの `image_id` が
最終的に正しいか」はフロント側では判定できない。そのため `editor.js` では
`session.busy` をロックとして使い、変更系リクエストが処理中の間は次の操作を
一切受け付けない（ポイント入力は無視、Undo/Redo/保存ボタンは無効化）ことで、
そもそも同じ画像に対して同時に飛ばないようにしている。

このロックは画像（セッション）ごとに独立している。画面に表示されるのは
常に1枚だが、裏ではA画像の処理が進行中のままB画像に表示を切り替える、
といったことが起こり得る——その場合でもA画像の処理はA画像のセッションの
`busy` だけを見ているので、B画像の操作をブロックしない。

## 動画の切り抜き（video.html / js/video/*）

画面は「今の手順だけを出す」形（仕様: `docs/superpowers/specs/2026-11-05-video-cutout-design.md` §3・§7）。

- **レイアウト**（`css/video.css`）: スマホ（900px 未満・縦長）は「進み具合 → ステージ → 操作パネル」の縦並びで、
  進むボタン（`.vpanel-actions`）と切り抜きの操作（`.vtools`）は画面の下に固定する。PC（900px 以上・横長）は左にステージ
  （その下に切り抜きの操作）、右に進み具合と操作パネルを置き、画面の高さちょうどに収める（パネルだけ中でスクロールする）。
  面の分け方は「配色」の節の「編集画面の区切り」。
  - ステージ（`.vstage`）: 動画を選ぶエリア / 範囲を選ぶ動画 / 点を打つフレーム / 処理中の表示と結果の動画
  - 操作パネル（`.vpanel`）: 今の手順の見出し・説明・ボタン
- **手順**: `動画 → 範囲 → 切り抜き → 背景色 → 完成`（名詞にそろえる。各手順の見出しは「〜してください」の文）。上の進み具合（`#stepper`）で今の手順を強調し、終わった手順に ✓ を付ける。
  終わった手順は表示しない。ステージとパネルの中身は `data-views="..."` に書いた手順のときだけ表示する
  （`page.js` の `renderView`。`currentView`: 送信済み → 完成 / ジョブあり → `jobView`（切り抜き or 背景色）/
  今日の回数が 0 → 動画を選ぶ / 長さが分かった → 範囲 / それ以外 → 動画を選ぶ）。手順が変わったら、スマホでは先頭までスクロールする。
- **切り抜きの操作**: 写真のアプリと同じく、`[残す｜消す] [元に戻す][やり直す] …… [次へ]` を下のツールバー（`.vtools`）にまとめる。
  「元に戻す」「やり直す」の文字は 640px 以下で隠してアイコンだけにする（style.css の `.history-btn`）。
- **切り抜き ↔ 背景色**: 「次へ」（`#next-btn`。送れる点の指定ができたら押せる）と「切り抜きに戻る」（`#back-btn`）で
  行き来する（送信するまで）。背景色の手順でもフレームは見本として表示するが、タップしても点は増えない。
- アップロードは利用者の操作が要らないので手順にせず、「この範囲で決める」で裏で始める。進み具合（`#step-upload`）は、送信に
  アップロードの完了が要る「背景色」の手順で初めて見せる。送信ボタンはアップロードの完了も待ち、`#send-hint` で
  「終わると送信できます」/「失敗しました。やり直してください」を出し分ける。失敗したときだけ「アップロードをやり直す」を出す。
- **切り抜き中**: ステージにメーター（`#job-progress`）を出す。キーウィは結果の欄（`#job-kiwi`。`.vwait` の外）に出て、書き出しの間ずっと走る（進み具合は追わない。幅はスマホで 84px、PC の幅（900px 以上）で 140px。完了・失敗の姿は下の「キーウィ」の表。準備中の `.vprepare-kiwi` も同じ幅）。処理の割合が分かる `tracking` の間は値と「NN%」、
  それ以外（準備中・仕上げ中）は `value` を外した動き続けるメーターにする（`showPhase`）。
- **別のフレームにも点を打てることを見せる**: フレームの真上に「点を打つフレーム N / 5 枚」の列（`.frame-bar`）を常に出し、
  タブの横に「＋ フレームを追加」（`#add-frame-btn`）を置く。パネルにも「別の場面にも点を打てます（5 枚まで）」と、
  どんなときに足すとよいか（途中で崩れる・カットの後・腕が欠ける）を常に書く。場面を選ぶ画面（`#frame-picker`）は、
  開いている間フレームの代わりにステージに出る。背景色の手順では追加ボタンは出さない。
- 範囲のパネルには、動画全体のうち選んでいる範囲に色を付けた帯（`#range-bar-fill`）を出す。
- 「別の動画にする」（範囲・切り抜き）と「別の動画を切り抜く」（完成）で最初に戻る。
- ホームで動画が選ばれていれば、起動時に `handoff.js` の `takeVideo` で受け取って `openVideo` する
  （受け渡しに失敗したときは `video.html?handoff=failed` でトーストを出す）。写真を選ばれたら「写真」の画面へ案内する。
- フレームのテンプレートの警告は、見た目のクラス名ではなく `data-frame-warning` で探す（`frame_set.js`）。

以下の番号は、手順の中で行う処理の順番。

1. **動画を選ぶ** … `<input type="file" accept="video/*">`。Content-Type は 1 回だけ決める:
   `file.type` が `video/mp4` / `video/quicktime` ならそれ、無ければ拡張子（`.mp4` `.m4v` → `video/mp4`、
   `.mov` → `video/quicktime`）、どちらでもなければその場で断る。200MB を超えるものもその場で断る。
2. **範囲を選ぶ** … `<video>` とスライダー 2 本。`clampRange` で「開始 0〜長さ、終了は 開始〜min(開始+10 秒, 長さ)」
   に丸める。「この範囲で決める」で `trimForUpload`（`trim.js`）→ `POST /video-jobs`。**ジョブを作った後は範囲を変えさせない**。
   - `trimForUpload` は「開始以下の最後のキーフレーム 〜 終わり + 1 秒」だけの動画を作る（仕様 `docs/superpowers/specs/2026-11-12-video-upload-trim-design.md`）。
     作れたら、**サーバーに送る時刻（範囲・preview-frame・preview・start の prompts）は全部 `元の時刻 − offsetMs`**（`toJobTime`。
     `frame_set.js` と `page.js` で変換する）。画面の時刻（スライダー・フレームの選択・タブの表示）は元の動画のまま。
     読めない形・ほとんど小さくならないときは元のファイルを丸ごと送り、offsetMs = 0
3. **アップロード** … 返ってきた `upload_url` に `XMLHttpRequest` で PUT（進捗バー。送る大きさも出す）。
   **Content-Type は 1. で決めた文字列をそのまま付ける**（署名の一部なので、違うと R2 が 403 を返す）。
   R2 は別オリジンなので `client-id` は付けない。失敗したら「アップロードをやり直す」（URL は 15 分有効）。
4. **切り抜き（残したい所をタップ）**（3. と並行）… `captureFrame` で開始位置のフレームを canvas に描き、長辺 2000px 以下に
   縮小して PNG にする（`/preview-frame` は長辺 2000px・10MB まで。10MB を超えたら JPEG にして送る）。iOS Safari で `seeked` がデコードより先に来て真っ黒になるのを避けるため、
   停止 → 移動 → `loadeddata`/`canplay`・`requestVideoFrameCallback` を待つ → 描いた結果が全部黒/透明なら
   ミュートで play()→pause() して 1 回だけやり直す（それでも駄目なら「プレビューをやり直す」）。それを `frame.png` として
   `POST /video-jobs/{id}/preview-frame` で登録する（サーバーが 1 回だけエンコードしてジョブごとに持つ）。
   登録が終わるまでは点を打てないので、`preview.js` が `.vcanvas-wrap` に `data-state="preparing"` を付け、フレームを暗くして
   「切り抜きの準備中…」（`.vprepare`）を重ねる（重ねた表示がタップを受けるので、準備中のタップは点にならない）。
   登録が終わると `ready` にして表示を消し、フレームの下に「準備ができました。残したい所をタップしてください」を緑の太字で出す
   （`.edit-status[data-tone="ready"]`）。動画ページの `.edit-status` は `style.css` の重ねる帯（`position: absolute`）を
   `video.css` で打ち消してフレームの下に出す（打ち消していなかった頃は PC でページの上端に描かれて見えなかった）。
   タップのたびに今の点の一覧を丸ごと `POST /video-jobs/{id}/preview` に送り、返ってきた alpha マスク（グレースケール PNG）を
   フレームに合成して（`applyMaskAlpha`）`canvas.js` で市松模様の上に出す（消える所は薄いフレームが透けて見える）。
   Undo / Redo は手元の点の一覧を戻す・進めて送り直すだけ（画像機能の `/upload`・`/segment`・`/undo`・`/redo` は使わない）。
   - リクエストは同時に 1 つ。応答待ちの間に点が変わったら、その応答は描かずに最新の一覧で送り直す
   - `503 PREVIEW_BUSY`（登録はサーバー全体で同時 2 つまで）は「混み合っています…」を出して 1・2・4 秒待って登録し直す
   - `409 PREVIEW_FRAME_NOT_FOUND`（混雑や期限切れで特徴量が捨てられた）は同じフレームを登録し直して 1 回だけやり直す
   - `X-Object-Present: false` なら「対象が見つかりませんでした」の警告（`#preview-warning`）を出し、送信させない
   - それ以外の失敗はトーストと「プレビューをやり直す」（登録し直して今の一覧を計算し直す）
   プレビューは本番のワーカーと同じモデル（SAM2.1 small）の 1 フレーム目なので「目安」とは書かない。
   動きが速い所は途中で欠けることがある旨だけ出す。点は 8 個まで（サーバーの上限）。
5. **背景色を選んで送信** … グリーン（既定）/ ブルー / マゼンタ。送信ボタンが押せるのは
   「アップロード完了」かつ「点が 1 つ以上」かつ「今の点の一覧のプレビューが出ていて `X-Object-Present: true`」かつ「まだ送っていない」とき。
   送るのは undo/redo を反映した今の点の一覧を `toNormalized(フレームx, フレームy, フレーム画像の幅, 高さ)`
   で 0〜1 にしたもの（`label` は「残す」→ `include`、「消す」→ `exclude`）。
6. **結果** … `pollJob` が 1 秒ごとに `GET /video-jobs/{id}`。タブが表示に戻ったら（`visibilitychange`）すぐ 1 回取る。
   `queued` は「準備中（GPU を起動しています）」、`tracking` は「処理中 NN%」。`done` で結果の再生とダウンロード
   （URL は 10 分有効）、`failed` は失敗コードごとの文言と「回数は戻りました / 戻りません」。
   **ダウンロード**は、署名付き URL の動画をページの中に全部受け取ってから保存し（`download.js` の `fetchVideo` → `save-file.js`）、
   そこで初めて「ダウンロードが完了しました」を出す。受け取っている間はボタンに割合を出す。
   受け取れないとき（R2 の CORS に無いオリジン = Cloud Run のプレビューの URL など・通信の切断）は、普通のリンクとして開き、完了とは言わない。
   GET が 404 なら「サーバーが再起動したため、やり直してください」を出して止める。
   `/start` の応答が届かなかった（通信の切断・タイムアウト）ときや `VIDEO_JOB_INVALID_STATE` のときは、
   サーバーでは開始できている可能性があるので、成功時と同じくポーリングして本当の状態を見る。
   GET がまだ `created` なら送れていなかったので、送信ボタンを戻す。

残り回数は `POST /video-jobs` と GET の `remaining_today` で更新する（その前は「1日3回まで」とだけ出す。
作る前に残りを返す API は無い）。0 になったら動画を選べなくする。送信後は結果が出るまで別の動画を選ばせない。

### 動画の API（js/api.js）

エラーは他の API と同じく `{ code }`。文言は `js/video/messages.js` が持つ。

| メソッド | パス | リクエスト | レスポンス |
|---|---|---|---|
| POST | `/video-jobs` | `{ size_bytes, content_type, start_ms, end_ms }` | 201 `{ job_id, upload_url, remaining_today }` |
| PUT | `upload_url`（R2 の署名付き URL） | 動画そのもの。`Content-Type` は申告したものと同じ | 200 |
| POST | `/video-jobs/{id}/preview-frame` | `multipart/form-data`, フィールド名 `file`（PNG / JPEG、10MB 以下、長辺 2000px 以下） | 204 |
| POST | `/video-jobs/{id}/preview` | `{ points: [{ x, y, label }] }`（1〜8 個。`/start` と同じ形） | 200 `image/png`（グレースケール 8bit の alpha マスク、255 = 残す。大きさは登録したフレームと同じ）、ヘッダー `X-Object-Present: true \| false` |
| POST | `/video-jobs/{id}/start` | `{ points: [{ x, y, label }], background }` | 202 `{ phase, failure_code, remaining_today }` |
| GET | `/video-jobs/{id}` | なし | 200 `{ phase, progress, failure_code, quota_refunded, download_url, remaining_today }` |

- エラーコード: 400 `INVALID_REQUEST_BODY` / `INVALID_RANGE` / `INVALID_POINTS` / `TOO_LARGE` /
  `UNSUPPORTED_CONTENT_TYPE` / `MISSING_CLIENT_ID`、404 `VIDEO_JOB_NOT_FOUND`、409 `UPLOAD_NOT_FOUND` /
  `VIDEO_JOB_INVALID_STATE`、429 `QUOTA_EXCEEDED`、503 `VIDEO_CUTOUT_DISABLED`（動画の環境変数かプレビューのモデルが無いとき）。
- プレビューのエラーコード: 400 `INVALID_PREVIEW_IMAGE`（フレームが PNG / JPEG でない・大きすぎる）、
  409 `PREVIEW_FRAME_NOT_FOUND`（フレーム未登録か特徴量が捨てられた）/ `VIDEO_JOB_INVALID_STATE`（送信後）、
  500 `PREVIEW_FAILED`、503 `PREVIEW_BUSY`。プレビューの 2 つはジョブの持ち主だけ・送信前だけ使え、利用ログにも記録しない。
- 回数を使うのは `/start` のときだけ（作成・アップロード・プレビューでは減らない）。
- `phase`: `created` / `queued` / `downloading` / `tracking`（`progress` 0〜1）/ `finishing` / `done` / `failed`。

## エディタの見た目（透過領域の可視化、js/canvas.js）

canvas 1枚に以下を下から順に重ねて描画している。

1. **市松模様**（`css/checker-colors.css` の `--checker-light` / `--checker-dark`）。
   `globalAlpha` を2秒周期のサイン波で往復させ、脈動して見えるようにしている
   （`requestAnimationFrame` で常時再描画）。
2. **元画像を半透明**(alpha 0.35)で表示。アップロード時に作った `session.thumbUrl`
   （File由来のBlob URL）をそのまま使い回すので追加の通信は発生しない。
3. **プレビュー画像**（`/get-preview` の結果）。切り抜き済みで不透明な部分は
   1, 2 を覆い隠す。
4. **ポイントのマーカー**。

これにより、まだ選択されていない(=プレビュー画像側で透明な)領域には
「脈動する市松模様」と「薄い元画像」が透けて見え、切り抜けていない場所が
直感的にわかるようにしている。

ポイント入力は `pointerdown` イベントに一本化している（`click` + `touchstart`
を両方使うと、ブラウザによってはタッチ後に合成クリックが発生して二重登録に
なるため）。座標は常に画像本来のピクセル座標系で保持・送信する。

## エラー・通知の表示（トースト、js/toast.js）

`showToast({ type, message, code })` が、画面上部からスライドインするカードを
表示する。

- `type` は `info` / `warning` / `danger` / `success` の4種類。それぞれ
  `tokens.css` の `--info` / `--warning` / `--danger` / `--success` を
  **カード背景全体**の塗りに使う。
- これらの背景は明るめの色なので、上に乗せる文字は `tokens.css` の
  **カード専用のテキスト色 `--card-text` / `--card-text-muted`**（濃い紺）を使っている。
  同じ状態色を白い面の上に「文字として」置くとき（アプリの「残す／消す」ボタンと、キャンバス上のタップ位置の印）は、
  読める濃さにした `--success-ink` / `--danger-ink` を使う。
- アイコンは `assets/info.svg` `assets/warning.svg` `assets/danger.svg`
  `assets/success.svg`（先頭）、閉じるボタンは `assets/X.svg`（末尾）を参照。
  パスは HTML ページ(`app.html`)基準の相対パス（先頭に `/` を付けない。付けるとサブパス
  配信で壊れる）。拡張子は `.svg` 前提。
- アイコンは `<img>` ではなく **CSSの`mask-image`（`background-color: currentColor`
  と組み合わせ）** で描画している。`<img src="....svg">` は外部リソースとして
  扱われ、SVG内部が `fill="currentColor"` に対応していてもページ側の文字色を
  反映できない（`currentColor` はDOM内に埋め込まれた `<svg>` 要素にしか効かない）
  ため。またこの `mask-image` のURLは、CSS変数(`--icon-src`)経由ではなく
  **JS(`applyMaskIcon()`)がインラインスタイルとして直接設定**している。CSS変数に
  `url(...)`を入れて別のスタイルシート側で参照すると、URLの解決基準が
  「変数を定義した場所」ではなく「`var()`を使っている側のスタイルシート」に
  なってしまう（ブラウザの仕様上の挙動）ため、意図しないパスを探しにいくバグの
  原因になる。インラインスタイルとして直接設定すればHTMLページ(`app.html`)を
  基準に解決されるので、この問題を避けられる。
- 4種類とも一定時間で自動的に消える（`AUTO_DISMISS_MS`: `danger`は
  エラーコードを確認する時間を考慮して6000ms、`info`/`success`は4000ms、
  `warning`は6000ms）。いつ消えるかが分かるよう、カード背景の下端に
  カウントダウンの帯（`.toast-progress`、CSSアニメーション
  `toast-progress-shrink` で残り時間に応じて縮んでいく）を表示している。
  アニメーションの長さは表示時と同じ `autoDismissMs` を `animationDuration`
  としてインライン設定しており、実際に消えるタイミングと帯が縮み切る
  タイミングが一致する。

`#edit-status`（`editor.js` の `setStatus` / `renderStatus`）は、画像の上端中央に重ねる帯。
処理中は「切り抜き中…」などの進行状況を、何もしていないときはポイントが0個の間だけ
「残したいところをタップしてください」という次の操作の案内を出す（1点目を置いたら消える）。
空のときは CSS の `:empty` で非表示。失敗時の詳細表示はトースト側に一本化している。

## 編集画面のツールバー（app.html / js/editor.js）

`[残す｜消す]  [元に戻す][やり直す]  ……  [透明｜白][保存]` の1行。
820px 以下では「元に戻す」「やり直す」の文字を隠してアイコンだけにする（読み上げは `aria-label`）。
640px 以下は 1 行に収まらず保存ボタンが画面の外に出るので、2 段にする:
上の段に `[残す｜消す]`（幅いっぱい）と `[元に戻す][やり直す]`、下の段に `[透明｜白]` と、残りの幅いっぱいの `[保存]`。
`.spacer` を幅 100% にして段を切っている（style.css の `@media (max-width: 640px)`）。

- **残す／消す**: 1つのトグルではなく2択のボタン（`#mode-keep` / `#mode-remove`、`aria-pressed`）。
  今どちらなのかが常に見えるようにするため。選択中を示す色の板（`.mode-switch::before`）が、
  切り替えると左右にスライドしながら色が変わる（残す＝`--success-ink`、消す＝`--danger-ink`。
  キャンバス上の印と同じ色）。板の位置は親の `data-mode` で決まり、`editor.js` の `applyMode` が設定する。
  「動きを減らす」設定ではアニメーションしない。API の `is_foreground` は 残す=true / 消す=false。
- **透明／白**: 保存する画像の背景（`#save-bg`。中身はラジオボタンなので、キーボードの矢印でも選べる）。
  透明 = 透過 WebP（既定）、白 = 白く塗った JPEG。`runSave` が押した時点の選択を `/save` の `background` で送る。
  写真を切り替えても選んだまま、開き直すと透明に戻る。塗りの青は保存ボタンだけにして、選択中は薄い水色と枠で見せる
  （動画の背景色の選択と同じ見せ方）。
- **画面の高さ**: `#app` は画面の高さちょうど（`100dvh`）に固定している。`min-height` にすると
  縦長の写真で canvas が画面より高くなり、ページがスクロールしてツールバーが画面外に出てしまう。
- **タップ位置の印**: canvas は縮小表示されるので、印の半径は「画面上で7px以上」になるよう
  表示倍率から計算している（`js/canvas.js` の描画処理）。

## 画像の追加エリア（js/strip.js）について

- アップロードの入口は2つある: 画像が1枚も無い間だけ表示する大きい
  `#dropzone` と、画像が1枚でもあれば表示される「＋ 写真を追加」ボタン（`#strip-add`）。
  追加ボタンは一覧(`#strip`)の外の左端に置いているので、画像が増えてスクロールしても常に見える。
  見た目はホーム画面の入口・`#dropzone` と同じ青い破線で、ドロップも受け付ける。どちらも同じ `handleFiles()` に合流する。
  `store` のセッション数で `dropzoneEl.hidden` / `stripWrapEl.hidden` を
  切り替えており、「最初は大きく、画像が増えたら小さく」という見た目を
  実現している。
- どちらの入口もドラッグ＆ドロップに対応。
- **写真の削除**: 各サムネイルの右上の ✕ で1枚ずつ、帯の右端の「保存済みを削除（N）」で保存が済んだ写真を
  まとめて一覧から消せる（`strip.js` の `deletePhoto` / `removeAndReselect`）。
  - まだ保存していない切り抜き（タップした点がある写真）を消すときだけ確認する。保存済み・未編集の写真はすぐ消える。
  - 開いている写真を消したら、その後ろ（無ければ前）の写真を開く。1枚も無くなったら編集画面を閉じる（`editor.close`）。
  - アップロード中・処理中の写真の ✕ は出さない（終わってから消してもらう）。
  - ブラウザ内の保存（`persist.js`）は store の変化を見て一緒に消える。サーバーに削除APIは無いので、
    サーバー側の画像は期限（10分）で自然に消える。
  - ✕ はPC（マウス）ではカーソルを乗せたとき・キーボードで選んだときだけ表示し、見えない間は押せない。
    タッチ端末では常に表示する。押せる範囲はサムネイル右上の 26px 四方だけ（中央付近まで広げると、
    写真を開こうとしたタップで削除してしまうため）。
  - 640px 以下では「保存済みを削除」はゴミ箱アイコンと枚数だけになる（読み上げは `aria-label`）。
- 写真を追加したら、**いちばん新しく追加した写真を自動で編集画面に開く**（2回目以降の追加でも）。
  まとめて選んだときはその中の最後の1枚を、アップロードが終わった時点で1回だけ開く。
  最後の1枚が失敗したら、同じ回で成功した最後の1枚を開く。開く前に利用者がサムネイルを
  選んだら自動では開かない（`strip.js` の `autoOpenBatch` / `maybeAutoOpen`）。
- 左右の矢印ボタン（PC向け）は、サムネイルが帯の幅に収まらずあふれているときだけ表示する
  （`strip.js` の `updateArrows`。サムネイルの増減と、帯の幅の変化を `ResizeObserver` で見て判定し直す）。
  タッチ端末ではスワイプでスクロールできるので、あふれていても CSS（`pointer: coarse`）で常に隠す。
- サムネイルは `session.status` に応じて右下に小さい色付きドット
  （`.status-dot`）を出す。アップロード中は青、編集中は金、保存中は黄、
  保存済みは緑、エラーは赤。`ready`（アップロード直後でまだ一度も開いていない
  状態）はドット無し（目立たせすぎない）。
- アップロード中・エラーのサムネイルはクリック不可（`disabled`）。
- サムネイルは毎回のstore更新のたびに全部作り直すシンプルな実装（差分更新は
  していない）。枚数が極端に多くなると描画コストが気になる可能性はあるが、
  通常の利用枚数では問題にならない想定。

## モバイル対応で意識したこと

- ポイント入力はPC/スマホで操作方法を変えず、「残す／消す」の2択ボタンに統一
- canvasの入力は `pointerdown` に一本化（`click` + `touchstart` の二重発火を回避）
- canvasに `touch-action: none` を指定し、ポイント入力中に画面がスクロールしないようにしている
- ツールバーのボタンは最低 44px の高さを確保（親指で押しやすいサイズ）
- ストリップの矢印ボタンは `@media (pointer: coarse)` で非表示にし、スマホでは
  素のタッチスクロールに任せる（PCではマウス操作の補助として矢印を出す）
- ヘッダー（ロゴ・写真｜動画・お問い合わせ）は幅 320px からどの幅でも 1 行に収め、横スクロールを出さない。
  必要な幅は、文字の「お問い合わせ」が入るとホームで 493px（編集画面 478px）、封筒のアイコンだと 439px（同 425px）、間とロゴも詰めると 369px（同 367px）。
  だから境目は 2 つ: 幅 500px 以下で封筒のアイコン、440px 以下で間（`.site-header .wrap` 8px・`.header-nav` 4px）とロゴを詰める。
  前は 400px と 420px で、幅 401〜472px の大きめのスマホで「お問い合わせ」が右に切れていた（2027-01-02 に直した）。
  ヘッダーの文言や文字の大きさを変えたら測り直し、`test/visual/header.spec.mjs` で確かめる。360px 未満で切り替えの左右の余白を 8px、
  お問い合わせのアイコンの押せる幅を 28px にする（以前は幅 320〜360px のホーム画面で右端が数 px はみ出していた。2026-12-18）
- 動画の画面の説明文は 15px 以上（`.vnote` 0.95rem・`.vhint` 0.9rem・`.vlimits` 1rem）、手順の見出し（`.vpanel-title`）は 1.4rem の太字。
  Duolingo のレッスン画面のように、見出しで「今なにをするか」がすぐ読めるようにしている（2026-12-18）

## セキュアコンテキストの制約について

`crypto.randomUUID()` は `https://` または `localhost` でしか使えない
（セキュアコンテキスト限定のAPI）。LAN内に `http://192.168.x.x:3000` の
ような形でホストし、iPhoneのSafariからアクセスすると `crypto.randomUUID`
自体が存在せず、呼び出した瞬間に例外で処理全体が止まる。PCのブラウザでは
気づきにくいが、LAN経由・スマホからのアクセスでは頻発するので注意。

`localId`（UI内でセッションを区別するためだけの値。暗号学的な安全性は不要）
の生成には `js/id.js` の `createLocalId()` を使い、`crypto.randomUUID()`
には依存しないようにしている。

`client-id`（`js/client-id.js`）は、使えるときは `crypto.randomUUID()` を使い、
無ければ `crypto.getRandomValues()`（セキュアコンテキスト以外でも使える）から
UUID v4 を組み立てる。

## ホーム画面からの写真・動画の受け渡し（js/home.js / js/handoff.js）

ホーム画面で写真を選ぶと、アプリ画面でもう一度選ばずにそのままアップロードが始まる。
動画を選ぶと、動画の画面で範囲の選択から始まる。

1. `home.js`: `<label class="start-zone">` の中の `<input type="file">`（エリアのどこを押しても開く）
   またはドロップで受け取ったものを種類で分ける（動画は `file.type` が `video/` か、拡張子が .mp4 / .m4v / .mov）。
   - 写真(1枚以上) → `handoff.js` の `saveFiles` で IndexedDB に保存し、`app.html` へ移動する
   - 動画(1本) → `saveVideo` で保存し、`video.html` へ移動する（`page.js` が `takeVideo` で取り出す）
   - 写真と動画を一緒に選んだ・動画を2本以上選んだ・どちらでもない → 移動せずにエリアの下にエラーを出す
   写真のアプリに動画を入れたとき・動画の画面に写真を入れたときは、もう一方の画面へ案内するトーストを出す。
2. `app.js`: 起動時に `takeFiles` で取り出し（同時に削除）、`initStrip` の戻り値の
   `handleFiles` に渡す。以降は、アプリ画面で選んだときと全く同じ流れになる。
3. 取り出し後に削除するので、リロードしても二重にアップロードされない。
   取り出されなかった写真も、保存から5分を過ぎたら次の取り出し時に捨てる。

**受け渡しに失敗した場合**（IndexedDB が使えないプライベートブラウズなど）は
`app.html?handoff=failed` に移動し、アプリ画面でトーストを出して選び直してもらう。
写真はブラウザの中で受け渡すだけで、`/upload` 以外でサーバーに送ることはない。

## ホーム画面の見た目（index.html / css/site.css）

文字を減らし、余白を広げた構成（仕様: `docs/superpowers/specs/2026-12-13-soft-look-design.md`）。上から次の順に 1 本の中央の列に並べる。

- **最初の画面**（`.start`。`min-height: 80svh`。860px 未満は `min-height: 0`）: 見出し（h1「難しい操作は必要なし！背景を簡単に消そう！」）・1 行の説明・
  演出の舞台（`#start-stage`。スマホとキーウィ）・選択エリア（`#start-zone`）・
  `<details class="start-details">`「くわしく」（対応形式と制限を「写真」「動画」の札を付けて 1 行ずつ。たたんである。開くと「くわしく」の真下に重ねるカードで出すので、開閉で他の要素は動かない）・エラー（`#start-error`）。
  並べ方は CSS グリッド（`grid-template-areas`）。幅 860px 以上は **左に舞台（スマホとキーウィ）、右に見出し → 説明 → 選択エリア → くわしく → エラー**。
  860px 未満は上から **見出し → 舞台 → 説明 → 選択エリア → くわしく → エラー**（スマホの高さは画面の約 3 割、`min(30svh, 220px)`）。
  舞台は `pointer-events: none` で、演出の途中でも選択エリアはいつでも押せる。例外は着地した後の手前のキーウィだけ（次の「触ると」）。
  演出（`js/popout.js`。仕様: `docs/superpowers/specs/2026-12-13-kiwi-phone-popout-design.md`）は、ページを開くたびに 1 回だけの 3 秒:
  写真 0〜0.6 秒（スマホに森の写真）→ 点線 0.6〜2.0 秒（キーウィの輪郭をなぞる）→ 跳ぶ 2.0〜3.0 秒（キーウィだけがスマホから出て手前へ着地）→ 以後は立つ。
  スマホは残り、画面には森だけが残る。着地したキーウィの幅は舞台の 40%（PC で約 183px、スマホで約 87px）。
  `prefers-reduced-motion: reduce` では動かさず、最初から最後の場面（森だけのスマホ、手前にキーウィ）を出す。演出の途中でタブが裏に回ったら、その時点で最後の場面にする（裏のタブで開いたときは、表に出たときに最初から演出する）。
  演出の途中で写真・動画を選ぶと、演出を止めてキーウィはそのまま右へ走り去る。
  **触ると**（2027-01-01 のオーナーの依頼。3 案を触って比べて「くすぐったがる」に決めた）: 着地した後のキーウィは、マウスを乗せる・押す、
  スマホでは押すと、くすぐったがる（`kiwi.js` の `tickle`）。触れるのはキーウィの形（`popout.js` の `HIT_D`。動かない透明の形）の上だけで、
  指を滑らせたときは普通にスクロールする。押すとどこかへ移る物と間違えないよう、枠・カーソルの変化・「押してね」の文字は付けない。
  飾りなのでキーボードや読み上げの対象にはしない。
  スマホの枠の色は `tokens.css` の `--phone-frame`（ライト・ダーク別）。
  手順の番号付きリストと特徴の 4 項目は無くした
- **ヘッダー**はスクロールしても常に上に出す（`position: sticky`。2027-01-01 のオーナーの依頼。トップだけで、`privacy.html` は固定しない）。
  高さ 73px は `site.css` の `.home` の `--header-height` で、例の高さと絵の大きさもこの値から決まる。ヘッダーの高さを変えたらここも直す。
  横向きのスマホなど高さ 480px 以下の画面では固定しない（画面の 2 割をふさぐため）。
- **例**（`.section` の中）: `.showcase` の行を 2 つ、写真（`#example-photo`）→ 動画（`#example-video`）の順に左右交互に並べる
  （動画の行は `.showcase-reverse`）。行ごとに見出しと 1 行の説明、切り抜き前 → 後の組（`.example`）。
  **1 画面に 1 つずつ**見せる（2027-01-01 のオーナーの依頼）: 1 行の高さを、画面からヘッダーを引いた高さ（`min-height: calc(100svh - var(--header-height))`）にして中身を真ん中に置く。スクロールは吸い付かせない。
  低い画面で入りきらないときは行のほうが伸びる。絵の大きさと並びは画面の形で変える（`site.css` の `.example-pair`）:
  縦長の画面（スマホ）は前と後を上下に積み、2 枚と文字が 1 画面に収まるいちばん大きい幅 / 横長（幅 1080px 未満）は左右に並べる /
  幅 1080px 以上で縦横比 5:4 以上のパソコンは文字と絵の 2 列で、幅は 1:1、前と後は上下に積む（オーナーの依頼。絵の幅は 420px まで）。
  説明はパソコンの 2 列だけ 4 行にし、続きの文は `.showcase-more` に入れる（スマホでは出さない。出すと 1 画面に収めるために絵が小さくなる）。
  説明の文はアプリが今できることだけを書く。機能を変えたらここも直す。
  絵（`.photo`）に枠線や下だけ太いふちは付けない（ボタンと同じ形になり、押せると思われるため。同日のオーナーの依頼）。角丸 16px だけ。
  写真は透明、動画は単色の背景で仕上がることが見て分かるようにしている。`figcaption` は無く、見出しと説明が `.showcase-text` にある。
  後の動画の左上に「グリーンバック」の札（`.example-tag`）を出す（アプリが書き出せる背景はグリーン・ブルー・マゼンタだけで、
  ネオンの緑は「合成用の単色」だと分からないと素の失敗に見えるため）。読み込み中の止め絵は `poster`（1.5 秒目のコマ）。
  動画の例は自動再生（ミュート・ループ）で、後の動画を前の動画の再生位置に合わせ続ける。「動きを減らす」設定では自動再生せず、1.5 秒目で止めて再生ボタンを出す。
  再生できないときは `home.js` が `#example-video` の行ごと隠す（写真の行だけが残る）
- 文字の大きさ（2026-12-18。オーナーの「Duolingo のサイトの文字の大きさや余白を見て反映して」で、duolingo.com を幅 500px と 1280px で測って合わせた）:
  `site.css` の `:root` の `--fs-*` にまとめてある。本文 17px（幅 860px 以上で 18px）、説明（最初の画面と例の行）17px（同 19px）、
  最初の画面の見出し `clamp(1.5rem, 7.5vw, 2rem)`（幅 320px でも「難しい操作は必要なし！」が 1 行に収まる。幅 1080px 以上のパソコンは 40px）、
  例の見出し 28px（同 40px、パソコンの 2 列では 48px、説明は 20px。Duolingo の「free. fun. effective.」と同じく太字・主役の文字色 `--accent-text`）。
  Duolingo は本文 17〜19px・見出し 32〜48px だが、日本語は同じ px でも字面が大きいので、PC の見出しは 48px でなく 40px にした。
  説明の 1 行は `max-width: 26em` で短く保つ。例の見出しと説明は、文字の下に絵を積む並びのとき中央寄せ（Duolingo のスマホ表示と同じ）、パソコンの 2 列では左寄せ。
  選択エリアのボタン（`.start-zone-title`）は Duolingo の「GET STARTED」と同じく幅をそろえた横長（`width: min(100%, 330px)`、高さ 52px、字間 0.04em）。
  写真の画面の `.dropzone-cta`、動画の画面の `.vselect-title` も同じ幅。ロゴ（`.wordmark`）は幅 720px 以上で絵 36px・文字 1.35rem
- 余白: `site.css` の本文の行間は 1.75（変更前 1.8）、例の行の上下は画面の高さから決まる（最低 12〜24px、パソコンの 2 列で 48px）、最初の画面の上下は 88px（幅 1080px 以上のパソコンは 40px）。
  左右の余白（`--gutter`）は幅 360px 未満 16px・360px 以上 20px・720px 以上 48px（オーナーの「もっと余白を」で 2026-12-13 に約 1.5 倍にした）。
  360px 未満を 16px に残すのは、文節の塊（`.nobr`）が 320px 幅でも 1 行に収まるようにするため
- 見出しや説明の折り返しは `.nobr`（`white-space: nowrap` の span）で文節ごとに区切る。文言を変えるときは区切りも見直す
- 「ここにドラッグ＆ドロップもできます」はマウス操作の端末（`hover: hover` かつ `pointer: fine`）でだけ表示する。

## キーウィ（js/kiwi.js / css/kiwi.css）

しゃべらないマスコット。絵（SVG）と走りの計算は純粋関数で、画面で動かすのが `mountKiwi`。
飾りなので `aria-hidden="true"`、読み上げは今の `role="status"` の文言のまま。文言は変えない。

- `KIWI_RUN` / `KIWI_VIEWBOX` … 走りの定数と SVG の viewBox
- `KIWI_HOP_SECONDS` / `KIWI_IDLE_FIRST` … 喜びジャンプの長さ（1 秒）と、立ってから最初のしぐさまでの秒数（4 秒）
- 姿は 5 種類。`setPose('stand' | 'run' | 'hop' | 'sad')` で切り替え、`tickle` だけは `tickle()` で始める
  - `stand` … 立ち姿。いつも息をしている（2.4 秒周期で体がわずかに膨らみ、頭と尾が少し遅れてついてくる。t=0 は動きの無い形なので例の画像は変わらない）。
    立ってから 4 秒後に、首をかしげる（少し行き過ぎて戻る）・地面をつつく・その場で小さく 2 回弾む のどれかを、4〜7 秒おきに入れる（間隔と種類は固定のシードで決まる）
  - `run` … 走り。足と尾を動かし、土ぼこりを出す。着地でつぶれ、跳んで伸びる
  - `hop` … 喜びジャンプ。2 回跳ねて（1 回 0.5 秒。1 回目が高く 2 回目は低い）、`KIWI_HOP_SECONDS` 秒で **自分で `stand` に戻る**（呼び出し側は戻す処理を書かない）。
    1 回の中は、ため（しゃがんでつぶれる）→ 跳ぶ（伸びる・上りで反り下りで前へ倒れる・足を引き寄せる・尾が跳ね上がる・いちばん高い所で目を細める）→ 着地（つぶれて少し伸びすぎて戻る）
  - `sad` … しょんぼり。0.55 秒で体がしぼみ、頭と尾を下げ（うつむきは少し行き過ぎて戻る）、目を半分閉じる。その後は形はそのままで重い息だけする。`setPose` で変えるまで続く
  - `tickle` … くすぐったがり（ホームだけ）。きゅっと縮み、目を「＞」にして体を左右に 5 回振り、足をばたつかせ、羽毛が 5 枚舞う。`KIWI_TICKLE_SECONDS`（1.25 秒）で自分で `stand` に戻る。
    途中で `tickle()` を呼ぶと、その時の姿からつないで頭からやり直す。`run`・`hop`・`sad` の間は何もしない
  - 動きの値は 2026-12-17 にオーナーの「少しチープ、躍動感を」で大きくした（走りは `KIWI_RUN`。もとの値は `kiwi.js` の注記）。
    ホームの動画の例（`assets/kiwi-example-*.mp4`）は前の走りのまま（本番のアプリで切り抜いた結果なので、作り直すときは同じ手順で）
- 部品の位置は姿ごとの純粋関数（`kiwiStandPose` / `kiwiHopPose` / `kiwiSadPose` / `kiwiTicklePose`、走りは `kiwiPose`）。時刻 → 部品の位置で、絵（SVG の部品）は変えない
- `kiwiSvg({pose, t, facing, ground, id})` … その時刻の姿の SVG 文字列（例の画像の書き出しに使う）。`stand` は `t < 4` 秒で動かない
- `mountKiwi(container, {pose, facing, ground})` → `{ setPose, tickle, pose, destroy }` … 画面で動かす。
  **1 つの置き場に 1 回だけ呼び**、置き場が消えるとき（状態表示が切り替わるとき）に必ず `destroy()` する。
  画面の外・タブが裏の間は `requestAnimationFrame` を止め、戻ると続きから動く。
  `setPose` は時刻を 0 に戻して新しい姿を始める。跳ねている途中で別の姿にしても、跳ね終わりの `stand` は割り込まない
  `prefers-reduced-motion: reduce` では走らせず、どの姿も立ち姿の静止画で止める（まばたきもしない）
- 色は `kiwi.js` の中で持つ（`tokens.css` には入れない。ダークモードでも同じ色。地面の影だけ地の色に合わせる）
- 跳ねるときは頭が枠の外へ出るので、`css/kiwi.css` の `.kiwi svg { overflow: visible }` で切らない

| 場所 | 出す | 出さない |
|---|---|---|
| ホーム（`#start-kiwi`。`popout.js` が舞台の中に作る。着地時の幅は舞台の 40%） | スマホから飛び出して手前に着地し、そのまま立つ（待機中のしぐさをときどき入れる）。ファイルを選ぶと走って去る | |
| 写真の選択エリア（`#dropzone-kiwi`） | 立つ | |
| 写真の編集 | | 画像の上の帯（2026-12-13）も、下の操作の欄（2026-12-16 に戻し、2027-01-01 のオーナーの依頼でまた外した）も。待ち時間は帯の文言だけで知らせる |
| トースト（`.toast-kiwi`。`js/toast.js`） | 失敗（danger）でしょんぼり | 成功（2027-01-01 のオーナーの依頼で外した）・情報・注意（アイコンのまま） |
| 動画の選択エリア・完成の欄（ダウンロードボタンの上） | | どちらも 2027-01-01 のオーナーの依頼で外した |
| 動画のプレビュー（フレームの上の「切り抜きの準備中…」の表示の中。`.vprepare-kiwi`） | 切り抜きの準備中です… | 切り抜きを計算中… / プレビューを準備し直しています…（この表示が出ず、フレームはタップできるままのため） |
| 動画の書き出しの結果（`#job-kiwi`。結果の欄の中で、`.vwait` の外） | 書き出しの間（待機中〜仕上げ中）はその場で走る。失敗・消えた（lost）ではしょんぼり。画面が幅 900px 以上のときは、キーウィが出ている間だけ、その分だけ結果の動画の高さを下げて収める。やり直しで隠し、次の書き出しでまた走る | 完成（オーナー判断で 2026-12-13 に外した。結果の動画を元の位置・大きさで見せる） |

`kiwi_selftest.html` は ES モジュールなので `file://` では開けない。
`python3 -m http.server 8123 -d frontend` で配信して開き、`#summary` の `data-failures` が 0 であることを見る。

例の画像・ファビコンは同じ `kiwi.js` をブラウザで開くスクリプト（`scripts/kiwi/`、Node + Playwright）で書き出す
（`node scripts/kiwi/render.mjs photo` → `assets/kiwi-example-before.png`、`favicon` → ファビコン一式）。
書き出した `assets/` は git で管理する。

## 検索エンジン対策（SEO / Bing・Edge検索）

公開URL: `https://chickren.goodbye-background.com/`（独自ドメイン。Cloud Run の `*.run.app` は使わない）
（Edgeの検索はBing。Googleでも同じ設定が効く）

- **`index.html`（ホーム画面）を検索の入口にする**: `<title>`・`description`・`canonical`・
  OGP・`robots`・構造化データ（JSON-LD、`WebApplication`）を `<head>` に入れてある。
  説明文は、ページに実際に書いてある機能（タップで指定 / Undo・Redo / 元の画質で保存）だけを
  述べている。「無料」などページに書いていないことは入れないこと。
- **`app.html`（編集画面）は `noindex`**: 中身が動的で検索に出す価値が薄く、紹介ページと
  評価が分散するため。検索に出したくなったら `<meta name="robots">` の行を消す。
- **`robots.txt` / `sitemap.xml`**: `index.html` と同じ場所に置く（サイトのルートから
  配信されること）。`robots.txt` では `app.html` を禁止しない（`noindex` は、ロボットが
  ページを読めて初めて効くため）。
- **ドメインを変えるとき**（独自ドメインにするなど）は、公開URLが書かれた次の5か所を
  すべて書き換える: `index.html` の `canonical` / `og:url` / JSON-LDの `url`、
  `robots.txt` の `Sitemap`、`sitemap.xml` の `<loc>`。
- **この設定だけでは検索に出ない**: Bing側にサイトを知らせる必要がある。
  1. Bing Webmaster Tools でサイトを登録し、所有権を確認する（HTMLのmetaタグか
     XMLファイルを `index.html` と同じ場所に置く方法が簡単）。
  2. 「サイトマップ」に `sitemap.xml` を送信し、「URL送信」でトップページを送信する。
  3. 反映には数日〜数週間かかる。確認は、Bingで `site:chickren.goodbye-background.com`
     を検索する（何も出なければ未登録）。
- 独自ドメインなので `*.run.app` のような共通ドメインの評価の付きにくさは無い。まずは
  「Goodbye Background」の完全一致での検索に出ることを目標にする。

## 既知の未対応

- 認証・エラーの詳細なリトライUIは未実装
- 画像の削除・並び替えUIは未実装
- ストリップにアップロードした画像は、現状いつまでも残り続ける（消す手段が無い）
