# トップの演出（Rive）: スマホから飛び出すキーウィ

Rive CLI（`rive`）のプロジェクト。`scene.rml` を直接書いて直す（生成スクリプトは使わない。Rive の編集画面で直した内容や id が消えるため）。

- `art/kiwi3q.svg` … 斜め前向きのキーウィの元の絵。`rive svg` で RML にして `scene.rml` に入れた（1 回だけ。以後は `scene.rml` を直す）
- いまあるもの: アートボード `KiwiPopout`、待機の動き `Idle`（3.2 秒のループ: 呼吸・体の上下・首かしげ・きょろきょろ・まばたき・翼のぱたぱた）
- まだ無いもの: スマホ・森・点線・飛び出し・スマホを奥へ追いやる動き

## コマンド

```bash
rive rive/kiwi-popout --verify                                  # 直すたびに。エラーなら終了コード 1
rive rive/kiwi-popout --screenshot=/tmp/a.png --advance=30      # 30 フレーム目（60fps）の絵
rive rive/kiwi-popout                                           # プレビューの窓（画面のあるパソコンで）
rive rive/kiwi-popout --publish                                 # サイトで使う .riv（rive login が要る。無料プランは透かし入り）
```

- 画面の無い環境（クラウドのコンテナ）では `--commands` で 2 枚目以降が真っ黒になる。1 枚ずつ `--screenshot --advance=N` で撮る
- Linux では `libegl1 libgles2 libx11-6` が要る
