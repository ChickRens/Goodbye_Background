# キーウィ（Rive）: サイトのマスコットの動き

Rive CLI（`rive`）のプロジェクト。`scene.rml` と `data/view_models.rml` を直接書いて直す（生成スクリプトは使わない。Rive の編集画面で直した内容や id が消えるため）。
絵は `frontend/js/kiwi.js` の SVG と同じ形・同じ色・同じ座標で描いてある。

## 中身

- アートボード `Kiwi`（340x340）。元の SVG の 340x270 の箱を下に置き、上に 70 の余白（跳ねても頭が切れない）
- view model `Kiwi`（ページから触る値。名前は `frontend/js/kiwi-rive.js` と合わせる）
  - `mode`（数）… 続く姿。0 = 立つ, 1 = 走る, 2 = しょんぼり
  - `hop`（合図）… 喜びジャンプを 1 回。終わると `mode` の姿に戻る
  - `poke`（合図）… タップされた反応を 1 回（びくっと縮む → 目を丸くして跳ねる → 着地して目を「＞」にしてふりふり）。終わると `mode` の姿に戻る
  - `shadowColor`（色）… 足元の影。明るい地と暗い地で変える
- ステートマシン `Kiwi`。3 つのレイヤーが同時に動く。レイヤーごとに別の節（Node）を動かすので、重ねても打ち消し合わない
  - `Mode` … 体の大きな動き。`Stand`（2.4 秒の呼吸）/ `Run`（0.4 秒で 2 歩）/ `Hop`（1 秒で 2 回跳ねて `Stand` へ）/ `Poke`（1 秒。タップの反応）/ `Sad` → `SadIdle`
  - `Gesture` … 立っている間だけ。2.5 秒待って、首かしげ・つつき・小さく 2 回弾む・ぶるぶる（身震い）・のび・もう少し待つ を重みつきで 1 つ選ぶ。立っていないと止まる。
    `Mode` と別の節（`Air` / `GestureLean` / `HeadGesture` / `TailGesture`）だけを動かす。しぐさの動きはこの 4 つをすべてキーする
  - `Blink` … まばたき。5 秒の中で 1 回と、続けて 2 回
- 躍動感のための作り: ため（跳ぶ前・走りの着地・しょんぼりの前に一度息を吸う）、反動（着地でつぶれて少し伸びすぎて戻る）、
  追従（頭・尾が体から数フレーム遅れる）、重なり（部品ごとに山の時刻をずらす）

## 状態を足すとき

- 続く姿: `mode` の番号を 1 つ決め、`Mode` レイヤーに `AnimationState` を足す。`Stand` からそこへの遷移（`mode == 番号`）と、そこから `Stand` へ戻る遷移（`mode == 0`）を書く。
  `frontend/js/kiwi-rive.js` の `RIVE_MODE` に名前と番号を足す
- 1 回だけの動き: view model に `Trigger` を足し、`AnyState` から入って、終わったら（exit 100%）`Stand` へ戻す（`poke` がその例）
- 立っている間のしぐさ: `Gesture` レイヤーに `AnimationState` を足し、`Wait` から `randomWeight` 付きの遷移（`mode == 0` と exit 100%）と、終わったら `Wait` へ戻る遷移を書く
- `Mode` の動きは、`Mode` が動かす節をすべてキーする（キーしない値は前の状態のまま残る）。変わらない値はフレーム 0 に 1 つだけ置く

## コマンド

```bash
rive rive/kiwi --verify                                                   # 直すたびに。エラーなら終了コード 1
rive rive/kiwi --screenshot=/tmp/a.png --advance=30                       # 立ち姿の 30 フレーム目（60fps）
rive rive/kiwi --screenshot=/tmp/a.png --data=mode=1 --advance=10         # 走る
rive rive/kiwi --screenshot=/tmp/a.png --data=hop=1 --advance=18          # 跳んでいちばん高い所
rive rive/kiwi --screenshot=/tmp/a.png --data=poke=1 --advance=13         # タップされて跳ねた所
rive rive/kiwi --publish                                                  # サイトで使う .riv（rive login が要る）
```

- `--publish` は Rive のアカウントが要る。**Cadet プラン以上のワークスペースで書き出さないと Rive のロゴ（スプラッシュ）が入る**。
  ロゴ入りの .riv はサイトに置かない
- 書き出した `build/kiwi.riv` を `frontend/assets/kiwi.riv` に置き、`frontend/js/kiwi.js` の `KIWI_RIV` にその場所を書くと、サイトのキーウィが Rive 版になる
- Linux では `libegl1 libgles2 libx11-6` が要る。画面の無い環境では `--screenshot --advance=N` で 1 枚ずつ撮る
