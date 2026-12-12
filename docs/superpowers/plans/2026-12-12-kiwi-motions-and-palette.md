# キーウィの動きの追加とサイトの配色 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** キーウィに「喜びジャンプ」「しょんぼり」「待機中のしぐさ」を足し、サイトの地とアクセントの色をキーウィ（`hsl(194 100% 68%)`）と同じ性質の配色にする。

**Architecture:** 動きは `frontend/js/kiwi.js` に「時刻 → 部品の位置」の純粋関数を動きごとに足し、`mountKiwi` の `setPose` で切り替える
（絵の部品・SVG は変えない）。写真の保存完了（`editor.js`）と動画の書き出し結果（`video/page.js`）から呼ぶ。
配色は `frontend/css/tokens.css` の値を差し替え、文字として使う水色の変数 `--accent-text` を 1 つ足す。

**Tech Stack:** Vanilla JS（ES モジュール、ビルドなし）、SVG、CSS カスタムプロパティ、Node（コントラストの確認スクリプト）、Playwright（確認）

**Spec:** `docs/superpowers/specs/2026-12-12-kiwi-motions-design.md`（動き）、`docs/superpowers/specs/2026-12-12-site-palette-design.md`（配色）。
前提の設計: `docs/superpowers/specs/2026-12-12-kiwi-mascot-design.md`

## Global Constraints

- **キーウィの色（kiwi.js の `C`）は変えない**。キーウィの色は `tokens.css` に入れない
- `setPose('stand' | 'run' | 'hop' | 'sad')`。`hop` は終わると自分で `stand` に戻る
- `prefers-reduced-motion: reduce` のときは、どの動きも「立つ」の静止画（今の `setPose` 無視の動きのまま）
- 「立つ」・「走る」の t の式と見た目は変えない。`kiwiSvg({ pose: 'stand', t })` は t < 4 秒で今と 1 バイトも違わない
  （例の画像 `scripts/kiwi/` の書き出しが変わらないように。既存テスト「立ち姿は時刻で体が動かない」もそのまま通す）
- 画面の文言は、写真の保存完了で帯に出す「保存しました」の 1 つを足すほかは変えない
- 配色: アクセントは彩度 75〜100%・明るさ 62〜75% で色相だけ変える。地・面・線は色相 194〜200 で彩度を落とす（値は Task 4）
- 文字と地の組み合わせは全て 4.5:1 以上。届かない値は色相・彩度を保ったまま明るさだけ動かす
- `accent-color` などの「塗り」は `--blue` のまま。「文字として」水色を使う所だけ `--accent-text`
- 例の画像・動画・ファビコンは変えない
- 最後のタスクで `?v=` を全ファイル `1.7.0` → `1.8.0` にそろえる（`frontend/README.md`「更新時のキャッシュ対策」）
- コメント・ドキュメントは日本語
- フロントのテストは `selftest.html` 方式（`[名前, 実行, 期待値]` の表、`#summary` の `data-failures` に失敗件数）。
  `python3 -m http.server 8123 -d frontend` で配信し、Node の `require('playwright')` の chromium で開く（`playwright install` はしない）

## Review Focus

1. **書き出しの done がポーリングで何度も届く**: 跳ねるのは done になった最初の 1 回だけ。2 回目以降の done で跳ね直さない → Task 3 の `showMeterKiwi は同じ phase では setPose しない` テスト
2. **保存完了の「保存しました」の間に別の写真を開く・もう一度保存する**: 1 秒後のタイマーが新しい状態表示を消さない → Task 2 のテスト
3. **跳ねている途中で setPose('run') などに変わる**: 途中から新しい動きに切り替わり、跳ね終わりの自動の `stand` が後から割り込まない → Task 1 のテスト
4. **「やり直す」で次のジョブ**: しょんぼり・立ったままのキーウィが消え、次の書き出しで今まで通り走る → Task 3 の `resetAll` の確認
5. **ダークモードのライトモードの切り替え**: どちらのモードでも、リンク・ラベル・手順の番号が読める（白地に明るい水色の文字が残らない）→ Task 4 のコントラストのスクリプトと、両モードのスクリーンショット

---

## ファイルの構成

| ファイル | 変更 |
|---|---|
| `frontend/js/kiwi.js` | 動きの純粋関数（`kiwiStandPose` / `kiwiHopPose` / `kiwiSadPose`）、`kiwiSvg` と `mountKiwi` が 4 つの pose を扱う |
| `frontend/js/kiwi_selftest.html` | 新しい動きのケース |
| `frontend/js/editor.js` | `setStatus` の `kiwi` を pose の文字列に。保存完了で `hop` |
| `frontend/video.html`・`frontend/js/video/page.js`・`frontend/css/video.css` | 書き出しのキーウィを `.vwait` の外へ。done → hop、failed/lost → sad |
| `frontend/css/tokens.css`・`checker-colors.css`・`site.css`・`style.css`・`video.css` | 配色 |
| `scripts/contrast.mjs` | `tokens.css` の文字と地の組み合わせのコントラストを両モードで確かめる |
| `frontend/README.md`・`frontend/js/*.js`・`*.html` | 動きの説明、`?v=1.8.0` |

---

### Task 1: キーウィの新しい動き（kiwi.js）

**Files:**
- Modify: `frontend/js/kiwi.js`
- Test: `frontend/js/kiwi_selftest.html`

**Interfaces:**
- Produces:
  - `export const KIWI_HOP_SECONDS = 1.0` — 喜びジャンプ全体の長さ（2 回跳ねる。1 回 0.5 秒）
  - `export const KIWI_IDLE_FIRST = 4` — 立ってから最初のしぐさまでの秒数（これより前は今の立ち姿と同じ）
  - `export function kiwiStandPose(t: number): Pose` — 今の `standPose` に待機中のしぐさを足したもの
  - `export function kiwiHopPose(t: number): Pose` / `export function kiwiSadPose(t: number): Pose`
  - `Pose` は今の `kiwiPose` の戻り値と同じ形 `{ bodyY, sx, sy, lean, headY, headRot, tail, feet: [{x,y,rot},{x,y,rot}], up, blink }`
  - `kiwiSvg({ pose: 'stand' | 'run' | 'hop' | 'sad', t, ... })`、`mountKiwi(...).setPose('stand' | 'run' | 'hop' | 'sad')`

向きの約束（今の transform の式から）: `headRot` が正 = くちばしが下を向く、`tail` が負 = 尻尾が下がる、`lean` が正 = 前のめり。

- [ ] **Step 1: `kiwi_selftest.html` にケースを足す（import に `KIWI_HOP_SECONDS, KIWI_IDLE_FIRST, kiwiStandPose, kiwiHopPose, kiwiSadPose` を足す）**

```js
['跳ねる長さと最初のしぐさの時刻', () => [KIWI_HOP_SECONDS, KIWI_IDLE_FIRST], [1, 4]],
['立ち姿は 4 秒まで今と同じ（例の画像が変わらない）', () => [0, 1, 2.5, 3.99].every(t => { const p = kiwiStandPose(t); return p.bodyY === 0 && p.lean === 0 && p.headRot === 0 && p.tail === 0 && p.headY === 0; }), true],
['30 秒の間に首かしげ（くちばしが上: headRot < -8）とつつき（lean > 15 かつ headRot > 20）が両方出る', () => { const ps = Array.from({ length: 3000 }, (_, i) => kiwiStandPose(i * 0.01)); return [ps.some(p => p.headRot < -8), ps.some(p => p.lean > 15 && p.headRot > 20)]; }, [true, true]],
['しぐさの始まりの間隔は 4〜7 秒で、全部同じではない', () => { /* 0.01 秒刻みで「動いていない → 動いている」になった時刻を集め、隣どうしの差を見る */ const starts = []; let prev = false; for (let i = 0; i < 6000; i++) { const p = kiwiStandPose(i * 0.01); const moving = p.lean !== 0 || p.headRot !== 0; if (moving && !prev) starts.push(i * 0.01); prev = moving; } const gaps = starts.slice(1).map((s, i) => s - starts[i]); return [starts.length >= 6, gaps.every(g => g >= 4 - 0.01 && g <= 7 + 0.01), new Set(gaps.map(g => g.toFixed(1))).size > 1]; }, [true, true, true]],
['同じ時刻なら同じ立ち姿（決まった種から間隔を決める）', () => JSON.stringify(kiwiStandPose(17.3)) === JSON.stringify(kiwiStandPose(17.3)), true],
['跳ねる: 0・0.5・1.0 秒は地面、0.25 秒は 30 以上高い', () => { const y = t => kiwiHopPose(t).bodyY; return [y(0), y(0.5), y(1), y(0.25) < -30, y(0.75) < -30]; }, [0, 0, 0, true, true]],
['跳ねる: 足も体と一緒に上がり、立ち姿の足より下に行かない', () => { const base = kiwiStandPose(0).feet; return Array.from({ length: 101 }, (_, i) => kiwiHopPose(i * 0.01)).every(p => p.feet.every((f, k) => f.y <= base[k].y + 0.0001)) && kiwiHopPose(0.25).feet[1].y < base[1].y - 20; }, true],
['跳ね終わり（1 秒以後）は立ち姿と同じ', () => JSON.stringify(kiwiHopPose(1.2)) === JSON.stringify(kiwiStandPose(0.2)), true],
['しょんぼり: 0 秒は立ち姿、0.4 秒以後はうつむき・尻尾が下がり・目が半分閉じたまま止まる', () => { const a = kiwiSadPose(0); const b = kiwiSadPose(0.4); const c = kiwiSadPose(9); return [a.headRot, b.headRot > 20, b.tail < -15, b.blink > 0.3 && b.blink < 0.85, JSON.stringify(b) === JSON.stringify(c)]; }, [0, true, true, true, true]],
['4 つの pose の SVG に NaN が混ざらない', () => ['stand', 'run', 'hop', 'sad'].some(p => [0, 0.21, 0.5, 3.3, 12.7].some(t => kiwiSvg({ pose: p, t }).includes('NaN'))), false],
['hop は跳ね終わると自分で立ち姿に戻る（transform が立ち姿と同じ）', () => withFake({}, ({ el, step, part }) => { const k = mountKiwi(el); step(0); const stand = part('upper').getAttribute('transform'); k.setPose('hop'); step(100); step(400); const mid = part('upper').getAttribute('transform'); step(1300); step(1400); const end = part('upper').getAttribute('transform'); k.destroy(); return [mid !== stand, end === stand]; }), [true, true]],
['跳ねている途中に setPose(run) すると走り、後から立ち姿に戻されない', () => withFake({}, ({ el, step, part }) => { const k = mountKiwi(el); k.setPose('hop'); step(100); step(300); k.setPose('run'); step(400); step(2000); step(2100); const a = part('upper').getAttribute('transform'); step(2200); const b = part('upper').getAttribute('transform'); k.destroy(); return a !== b; }), true],
['跳ね終わって立った後に setPose(hop) をもう一度呼ぶと、また跳ねる', () => withFake({}, ({ el, step, part }) => { const k = mountKiwi(el); k.setPose('hop'); step(0); step(1500); k.setPose('hop'); step(1600); step(1800); const a = part('upper').getAttribute('transform'); k.destroy(); return a.includes('translate(0 -'); }), true],
['動きを減らす設定では hop・sad も立ち姿のまま', () => withFake({ reduced: true }, ({ el, step, part }) => { const k = mountKiwi(el); const a = part('upper').getAttribute('transform'); k.setPose('hop'); step(100); step(350); const b = part('upper').getAttribute('transform'); k.setPose('sad'); step(900); const c = part('upper').getAttribute('transform'); k.destroy(); return [a === b, a === c]; }), [true, true]],
```

`withFake` の `step(ms)` は今の自己テストのもの（予約中の rAF を ms のタイムスタンプで 1 回ずつ呼ぶ）。今あるケースは全部残す。

- [ ] **Step 2: 配信して開き、新しいケースが失敗することを確かめる**

Run: `python3 -m http.server 8123 -d frontend &` のあと Playwright で `http://localhost:8123/js/kiwi_selftest.html` を開き `#summary` の `data-failures` を読む
Expected: import 失敗（`KIWI_HOP_SECONDS` が無い）でページが落ちる、または新しいケースが失敗

- [ ] **Step 3: `kiwi.js` に動きを足す**

- `standPose` を `kiwiStandPose(t)` にして export。t < `KIWI_IDLE_FIRST` は今と同じ値。以後、しぐさの始まりの時刻を
  `s_0 = 4`、`s_{k+1} = s_k + 4 + 3 × h(k)`（`h(k) = frac(sin(k × 12.9898) × 43758.5453)`、0〜1 の決まった擬似乱数）で決め、
  種類は `h(k + 100) < 0.5` なら首かしげ、それ以外はつつき。首かしげは 0.9 秒（くちばしを上へ `headRot` 最小 −14 前後、なめらかに行って戻る）、
  つつきは 0.6 秒（`lean` 最大 22 前後・`headRot` 最大 30 前後で 2 回つつく）。動いていない間は全部 0（Step 1 のテストが「動いている」を 0 以外で見る）。1 つのしぐさの途中（つつきの 2 回の間も）は `lean`・`headRot` が両方 0 に戻らないこと（戻ると始まりを 2 回数えてしまう）。値は −0 にしない。
  時刻から k を探すのは毎回先頭から足し上げてよい（1 分で 10 回程度）。
- `kiwiHopPose(t)`: 0.5 秒ごとに `bodyY = −40 × sin(π × 位相)`。足は立ち姿の点を `bodyY` だけ上げる。着地の前後で少しつぶれる（`sx`/`sy`）、
  `up` は高さの割合（影が小さくなる）。t ≥ `KIWI_HOP_SECONDS` は `kiwiStandPose(t − KIWI_HOP_SECONDS)`。
- `kiwiSadPose(t)`: 0〜0.4 秒で立ち姿から `headRot 25`・`headY 6`・`tail −20`・`lean 4`・`blink 0.6` へなめらかに移り、その後は動かない。
- `kiwiSvg` と `mountKiwi` の `render` は pose → 関数の表（`{ stand: kiwiStandPose, run: kiwiPose, hop: kiwiHopPose, sad: kiwiSadPose }`）で引く。土ぼこりは run だけ。
- `mountKiwi` の `frame` で、`cur === 'hop'` かつ `t ≥ KIWI_HOP_SECONDS` になったら `cur = 'stand'`、`t -= KIWI_HOP_SECONDS`（続けて立つ）。
  `setPose` は今のまま（同じ pose なら何もしない。違えば t=0 から）。

- [ ] **Step 4: 自己テストを開き、全件通ることを確かめる**

Expected: `data-failures="0"`（今の 32 件 + 新しい 14 件）。`scripts/kiwi/render.mjs photo` を実行して `frontend/assets/kiwi-example-before.png` の sha256 が変わらないことも確かめる（`git status` で差分なし）

- [ ] **Step 5: Commit**

```bash
git add frontend/js/kiwi.js frontend/js/kiwi_selftest.html
git commit -m "キーウィに喜びジャンプ・しょんぼり・待機中のしぐさを足す"
```

---

### Task 2: 写真の保存完了で跳ねる（editor.js）

**Files:**
- Modify: `frontend/js/editor.js`

**Interfaces:**
- Consumes: `mountKiwi(...).setPose('hop')`、`KIWI_HOP_SECONDS`（Task 1）
- Produces: `setStatus(text, { kiwi: false | 'run' | 'hop' })`（今の `kiwi: true` は全部 `'run'` に置き換える）

- [ ] **Step 1: `setStatus` の `kiwi` を pose の文字列にする**

`statusKiwi` に pose（または false）を持ち、`renderStatus` は `kiwi.setPose(showKiwi ? statusKiwi : 'stand')`。今の 4 か所の `{ kiwi: true }` を `{ kiwi: 'run' }` に。

- [ ] **Step 2: 保存完了で「保存しました」とキーウィの hop を出し、`KIWI_HOP_SECONDS` 秒後に消す**

`runSave` の成功時、`if (localId === currentLocalId) setStatus('')` を `setStatus('保存しました', { kiwi: 'hop' })` に変え、
`KIWI_HOP_SECONDS × 1000` ms 後に「そのとき帯がまだこの『保存しました』なら」`setStatus('')` する
（`setStatus` を呼ぶたびに増える番号を覚えておき、番号が変わっていたら消さない）。トースト・ダウンロードは今のまま。

- [ ] **Step 3: ブラウザで確かめる**

サーバー（`cargo run`）は無くてよい: Playwright で `app.html` を開き、`saveImage`・`getCompletedImage` の API を `page.route` で偽の応答にして保存を通す
（偽の応答の作り方は API の形 `frontend/js/api.js` を見る）。確かめること:
- 保存完了の直後、帯に「保存しました」とキーウィ（`.edit-kiwi` が表示）、0.25 秒後に upper の transform に `translate(0 -` がある
- 1.2 秒後に帯が空・キーウィが隠れている
- 「保存しました」の間に `setStatus` が別の文言で呼ばれる場合（例: もう一度保存を押す）、1 秒後にその文言が消えていない
- `prefers-reduced-motion: reduce` でも「保存しました」は出て 1 秒後に消える
スクリーンショットを 1 枚（跳ねている途中）撮る。

- [ ] **Step 4: Commit**

```bash
git add frontend/js/editor.js
git commit -m "写真の保存が終わったらキーウィが跳ねる"
```

---

### Task 3: 動画の書き出し結果でキーウィが跳ねる・しょんぼりする

**Files:**
- Modify: `frontend/video.html`、`frontend/js/video/page.js`、`frontend/css/video.css`

**Interfaces:**
- Consumes: `setPose('hop' | 'sad')`（Task 1）

- [ ] **Step 1: `#job-kiwi` を `.vwait` の外へ出す**

`video.html` の `#job-kiwi` を `#job-wait` の直前（同じ `.vstage-result` の中）へ移す。done で `.vwait` が隠れてもキーウィは残る。
CSS は大きさ（スマホ 84px・900px 以上 140px）と中央寄せを今のまま保つ（セレクタが `.vwait` に依存していたら直す）。

- [ ] **Step 2: `showMeterKiwi(phase)` を結果まで扱う**

- 書き出しの間（`EXPORT_PHASES`）: 表示して `run`
- `done`: 表示して `hop`（跳ね終わると kiwi.js が立ち姿に戻す）
- `failed`・`lost`: 表示して `sad`
- それ以外（`created` など）: 隠す
- **同じ phase で続けて呼ばれたら何もしない**（最後に扱った phase を覚える）。done がポーリングで何度届いても跳ね直さない
- `resetAll` で隠し、覚えた phase も消す（次のジョブで今まで通り走る）

- [ ] **Step 3: 動画の自己テスト（`frontend/js/video/selftest.html`）は触らない。ブラウザで確かめる**

`video.html` を開き、ジョブの API（`/video-jobs` 系、`frontend/js/api.js` の形）を `page.route` で偽の応答にして、phase を queued → tracking → done と進める。確かめること:
- tracking で走る、done で `#job-kiwi` が表示のまま跳ね（upper の transform に `translate(0 -`）、1.2 秒後に立ち姿
- done の応答をもう 1 回返しても跳ね直さない
- failed で `#job-kiwi` が表示され、頭が下がっている（head の transform の rotate が 20 以上）。lost も同じ
- 「やり直す」（`resetAll`）の後は `#job-kiwi` が隠れ、次の送信の queued で走る
- 幅 390px・1280px、ライト・ダークで done と failed のスクリーンショット（キーウィが完成の動画・失敗の文言に重ならない）

- [ ] **Step 4: Commit**

```bash
git add frontend/video.html frontend/js/video/page.js frontend/css/video.css
git commit -m "動画の書き出しが終わったら跳ね、失敗したらしょんぼりする"
```

---

### Task 4: サイトの配色をキーウィに合わせる

**Files:**
- Modify: `frontend/css/tokens.css`、`frontend/css/checker-colors.css`、`frontend/css/site.css`、`frontend/css/style.css`、`frontend/css/video.css`
- Create: `scripts/contrast.mjs`

**Interfaces:**
- Produces: CSS 変数 `--accent-text`（文字として使う水色）

- [ ] **Step 1: `scripts/contrast.mjs` を書く（先に今の tokens.css で動かして、新しい値を入れる前の基準にする）**

`node scripts/contrast.mjs` で `frontend/css/tokens.css` を読み、`:root` とダークモードの `:root` それぞれの変数（`#hex` と `hsl(H S% L%)`、`var(--x)` の参照を解決）から、
次の組を WCAG のコントラスト比で計算して表に出し、4.5 未満が 1 つでもあれば終了コード 1:
`ink/bg`、`ink/surface`、`ink-muted/bg`、`ink-muted/surface`、`accent-text/bg`、`accent-text/surface`、`accent-text/blue-soft`、
`on-blue/blue`、`on-blue/blue-hover`、`card-text/danger`、`card-text/warning`、`card-text/success`、`card-text/info`、
`success-ink/surface`、`danger-ink/surface`、`on-status-ink/success-ink`、`on-status-ink/danger-ink`。
ダークモードで上書きされない変数はライトの値を使う。`--accent-text` が無い間はその組を飛ばして「無い」と出す。

Run: `node scripts/contrast.mjs`
Expected: 今の値で全部 4.5 以上（終了コード 0）。`accent-text` の組は「無い」

- [ ] **Step 2: `tokens.css` の値を差し替える**

ライト（`:root`）:
`--bg hsl(194 60% 97%)` / `--surface #fff` / `--ink hsl(200 50% 14%)` / `--ink-muted hsl(200 22% 36%)` / `--line hsl(194 45% 86%)` / `--border hsl(194 35% 76%)` /
`--blue hsl(194 100% 68%)` / `--blue-hover hsl(194 100% 60%)` / `--blue-soft hsl(194 100% 94%)` / `--blue-soft-hover hsl(194 100% 89%)` / `--on-blue hsl(200 50% 14%)` /
`--accent-text hsl(194 100% 30%)` / `--danger hsl(4 100% 75%)` / `--warning hsl(42 100% 64%)` / `--success hsl(145 75% 62%)` / `--info hsl(194 100% 75%)` / `--secondary hsl(42 100% 64%)` /
`--card-text`・`--card-text-muted` は `--ink` と同じ色相の濃い色 / `--success-ink hsl(145 80% 28%)` / `--danger-ink hsl(4 75% 42%)` /
`--overlay-bg`・`--shadow` は `hsl(200 50% 14% / 0.86)`・`hsl(200 50% 14% / 0.18)`

ダーク:
`--bg hsl(197 30% 10%)` / `--surface hsl(197 25% 15%)` / `--ink hsl(194 30% 94%)` / `--ink-muted hsl(197 18% 68%)` / `--line hsl(197 20% 24%)` / `--border hsl(197 18% 32%)` /
`--blue hsl(194 100% 68%)` / `--blue-hover hsl(194 100% 76%)` / `--blue-soft hsl(194 50% 20%)` / `--blue-soft-hover hsl(194 50% 25%)` / `--on-blue hsl(200 50% 10%)` /
`--accent-text hsl(194 100% 68%)` / `--success-ink hsl(145 75% 62%)` / `--danger-ink hsl(4 100% 75%)` / `--on-status-ink hsl(200 50% 10%)` /
`--overlay-bg hsl(197 30% 6% / 0.88)` / `--overlay-text`・`--shadow` は地と同じ色相

ファイル先頭の「配色: 青ベース…」のコメントを、新しい考え方（キーウィと同じ性質の配色、塗りの `--blue` と文字の `--accent-text` を分ける理由）とコントラスト比の数字に書き直す。

- [ ] **Step 3: `node scripts/contrast.mjs` を通す**

Expected: 終了コード 0。4.5 未満の組があれば、その色の明るさだけを動かして直し、コメントの数字も合わせる

- [ ] **Step 4: 文字としての水色を `--accent-text` に替える**

`color: var(--blue)` / `color: var(--primary)` / `color: var(--highlight)` で**文字**を塗っている所（今: `site.css` 30・114・241・410・438 行、`style.css` 83・280 行、`video.css` 170・256・523・703 行付近）を
`var(--accent-text)` にする。`background`・`border`・`accent-color`・`outline` は替えない。行ごとに「文字か塗りか」を見て決める。
`checker-colors.css` はライト `hsl(194 30% 93%)`/`hsl(194 22% 83%)`、ダーク `hsl(197 22% 24%)`/`hsl(197 25% 18%)`。
`style.css`・`video.css` に直接書いた色（`#…`・`rgba(…)`・`hsl(…)`）は、色相が地から浮くものだけ変数に寄せる（キーウィの絵・動画の上の重ね表示など、意図して固定の色は残す）。

- [ ] **Step 5: 画面で確かめる**

`index.html`・`app.html`・`video.html`・`privacy.html` を幅 390px と 1280px、ライトとダークで開いてスクリーンショット（計 16 枚）。見ること:
白地に明るい水色の文字が残っていない、ボタン（`--blue`）の文字が濃い紺、コンソールエラー 0。
自己テスト（kiwi・video）も `data-failures="0"` のまま。

- [ ] **Step 6: Commit**

```bash
git add frontend/css scripts/contrast.mjs
git commit -m "サイトの配色をキーウィと同じ性質の色にそろえる（文字用の水色 --accent-text を追加）"
```

---

### Task 5: ドキュメントとキャッシュの版番号

**Files:**
- Modify: `frontend/README.md`、`?v=1.7.0` を含む全ファイル（`grep -rln "v=1.7.0" frontend` で 17 ファイル）、`CLAUDE.md`

- [ ] **Step 1: `?v=1.7.0` → `?v=1.8.0` を全ファイルでそろえる**

Run: `grep -rn "v=1\.7\.0" frontend | wc -l`
Expected: 0（置き換え後）。`grep -rn "v=1\.8\.0" frontend` が置き換え前の 1.7.0 と同じ件数

- [ ] **Step 2: `frontend/README.md` を更新**

「キーウィ」の節に 4 つの pose と出る場面（保存完了の hop、書き出しの done → hop・failed/lost → sad、トップの待機中のしぐさ）、
表示・非表示の表に書き出し結果の行を足す。配色の節（または tokens.css の説明）に `--accent-text` と、文字は `--accent-text`・塗りは `--blue` の使い分け、
`node scripts/contrast.mjs` で確かめることを書く。

- [ ] **Step 3: `CLAUDE.md` の「コマンド」に `node scripts/contrast.mjs`（配色を変えたら実行）を 1 行足す**

- [ ] **Step 4: 自己テスト 2 つを通し、Commit**

```bash
git add -A frontend CLAUDE.md
git commit -m "キーウィの動き・配色のドキュメントと ?v=1.8.0"
```
