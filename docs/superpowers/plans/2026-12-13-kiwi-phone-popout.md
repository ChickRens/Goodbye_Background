# トップのキーウィがスマホから飛び出す演出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** トップの最初の画面を「左: スマホとキーウィ／右: 見出し・説明・ボタン」にし、スマホに映った森の写真からキーウィだけが切り抜かれて飛び出し、手前に着地する演出を付ける。

**Architecture:** 森の絵（`forestSvg`）を `frontend/js/` に移し、ブラウザで描けるようにする。
新しい `frontend/js/popout.js` を作る。中身は次の 3 つ。
- 時刻から演出の段階を返す純粋な関数。
- スマホの SVG を作る関数。
- 画面で動かす `mountPopout`。

飛び出したキーウィは既存の `mountKiwi`（`kiwi.js`）で動かす。`home.js` は今の立つキーウィの代わりに `mountPopout` を使う。

**Tech Stack:** Vanilla HTML/CSS/JS（ビルド無し、ES モジュール）。テストは自己テストのページ（`kiwi_selftest.html` と同じ形）と Node + Playwright。

**Spec:** `docs/superpowers/specs/2026-12-13-kiwi-phone-popout-design.md`

## Global Constraints

- 外部の動きのライブラリ（Rive など）は入れない。追加で読み込む画像・動画ファイルも作らない（森とキーウィはコードで描く）。
- 演出はページを開くたびに 1 回だけ。全部で約 2.5 秒にする。段階の時刻は次のとおり（秒）。
  - 写真: 0〜0.5
  - 点線: 0.5〜1.2
  - 跳ぶ: 1.2〜2.2（= `KIWI_HOP_SECONDS` の 1.0 秒）
  - 2.2 以降は立つ
- 演出の途中でもボタン・選択エリアはいつでも押せる。
- **スマホは残り、画面には森だけが残る**。キーウィだけがスマホから出る。
- `prefers-reduced-motion: reduce` では動かさない。最初から最後の場面（スマホに森だけ、キーウィは手前に立つ）を出す。
- パソコン（幅 860px 以上）: 左にスマホとキーウィ、右に見出し・説明・選択エリア・くわしく。
- スマホ（860px 未満）: 上から見出し → スマホとキーウィ → 説明 → 選択エリア → くわしく。スマホの高さは画面の約 3 割まで。
- 変えないもの: 見出し・説明・ボタン・「くわしく」の文言、`<head>`（title・meta・OGP・preload）、配色の変数の値、例の素材（`frontend/assets/kiwi-example-*`）、下の段（showcase の 2 行）。
- 色は `tokens.css` の変数で書く（キーウィと森の色は `kiwi.js`・`forest.js` の中のまま）。新しい色の変数はライト・ダーク両方に入れる。
- `frontend/` の文言（コメントを含む）を変えたら `python3 scripts/fonts/subset.py && python3 scripts/fonts/subset.py --check` を通し、作り直した woff2 もコミットする。
- 確認: `python3 -m http.server <port> -d frontend` で配信する。Node の `require('playwright')` を使い、`playwright install` はしない。自己テストは `#summary` の `data-failures` が 0。
- 既存のコメント・ドキュメントは日本語。追記も日本語でそろえる。
- コミットの末尾は必ず次の 2 行（他の署名を付けない）:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_016PphTkLxwfmxfn1f7qQagZ
  ```
- `?v=` は Task 4 で 1 回だけ 1.8.6 → 1.8.7 に上げる。

## Review Focus

1. **スマホで、選択エリアのボタンが最初の画面から押し出される**: 375×667 で `.start-zone-title` の下端が 667 以内であること。→ Task 3 の確認。
2. **演出の途中で写真を選ぶ**: キーウィは演出を止めて、そのまま右へ走り去ること。跳ぶ位置の計算と走り去る動きがぶつからないこと。→ Task 2 の `finish()` のテストと、Task 3 の確認（演出の 1.5 秒目に `setInputFiles`）。
3. **演出の途中でタブを裏にする**: 戻ったら最後の場面になっていること。途中で止まったままにしない。→ Task 2 のテスト（`document.hidden` を偽装）。
4. **幅 320px で飛ぶキーウィが横にはみ出す**: `scrollWidth <= innerWidth` が、演出の間も終わった後も成り立つこと。→ Task 3 の確認。
5. **ダークモードでスマホの枠が見えない、または浮く**: → Task 3 のダークのスクリーンショットを目で見る。

---

### Task 1: 森の絵をブラウザから読める場所へ移す

**Files:**
- Move: `scripts/kiwi/forest.js` → `frontend/js/forest.js`（`git mv`。中身は変えない）
- Modify: `scripts/kiwi/render.mjs`（森の import 先。2 か所）
- Modify: `scripts/kiwi/README.md`（森の場所の記述）
- Modify: `frontend/assets/fonts/*.woff2`（forest.js のコメントの文字が入るので作り直す）

**Interfaces:**
- Produces: `import { forestSvg } from './forest.js?v=…'`。引数は `forestSvg({ width, height, layer: 'back' | 'front' })` で、`<svg>` の文字列を返す。

- [ ] **Step 1: 移す前の写真の例の sha256 を控える**

  Run: `sha256sum frontend/assets/kiwi-example-before.png`

- [ ] **Step 2: `git mv` して、`render.mjs` の `'/scripts/kiwi/forest.js'` を `'/js/forest.js'` に直す**
  - `render.mjs` のサーバーは `/js/` を `frontend/js/` に読み替えるので、そのままで届く。

- [ ] **Step 3: 写真の例を書き出し直して、同じ絵になることを確かめる**

  Run: `NODE_PATH=$(npm root -g) node scripts/kiwi/render.mjs photo && sha256sum frontend/assets/kiwi-example-before.png`
  Expected: Step 1 と同じ sha256。`git status` で PNG に変更が無い。

- [ ] **Step 4: 書体を作り直す**

  Run: `python3 scripts/fonts/subset.py && python3 scripts/fonts/subset.py --check`
  Expected: 終了コード 0

- [ ] **Step 5: コミット**（`git add -A scripts/kiwi frontend/js/forest.js frontend/assets/fonts`）
  - メッセージ「森の絵を frontend/js/ に移す（トップの演出でブラウザから描くため）」

---

### Task 2: 演出のモジュール `popout.js` と自己テスト

**Files:**
- Create: `frontend/js/popout.js`
- Modify: `frontend/js/kiwi_selftest.html`（演出のテストを足す。既存の `withFake` を使う）

**Interfaces:**
- Consumes:
  - `kiwi.js` の `kiwiSvg`、`mountKiwi`（戻り値は `{ setPose, destroy }`）、`KIWI_HOP_SECONDS`（1.0）。
  - Task 1 の `forestSvg`。
- Produces:
  - `export const POPOUT_TIMES = Object.freeze({ trace: 0.5, jump: 1.2, done: 2.2 })`（各段階が始まる秒）
  - `export function popoutState(t: number) => { phase: 'photo' | 'trace' | 'jump' | 'done', trace: number /*0〜1*/, jump: number /*0〜1*/, kiwiInPhone: boolean }`
  - `export function popoutJumpPos(p: number /*0〜1*/) => { x: number, y: number, scale: number }`
    - 舞台（`.start-stage`）の中の位置を、幅・高さに対する割合（0〜1）で返す。`scale` は着地後の大きさを 1 とした大きさ。
  - `export function phoneSvg({ ground: 'light' | 'dark' }) => string`
    - スマホの枠と画面の `<svg>`。画面の中は、森の奥（back）→ `<g data-part="phone-kiwi">`（キーウィ）→ 森の手前（front）→ `<g data-part="outline">`（点線）の順に重ねる。
  - `export function mountPopout(stage: HTMLElement, { ground }) => { kiwiEl: HTMLElement, kiwi: { setPose, destroy }, finish(): void, destroy(): void }`
    - `kiwiEl` は飛び出して手前に立つキーウィの要素。`id="start-kiwi"` を付けて、home.js が `is-running` を付けられるようにする。

**決めたこと:**
- スマホの画面は縦長の 600×1000（SVG の単位）。
  - 森は `forestSvg({ width: 600, height: 1000, layer })` で描く。
  - 画面の中のキーウィは表示幅 300（`kiwiSvg` の表示範囲 340×270 を 300/340 倍）、体の中心は横 50%、足の裏は高さの 0.89 に置く（写真の例と同じ足元の線）。
- 枠は角丸の四角。色は新しい変数 `--phone-frame`（ライト `hsl(200 30% 22%)`、ダーク `hsl(197 20% 34%)`）と `--surface` を使う。この 2 つは Task 3 で `tokens.css` に足す。Task 2 のテストでは見た目は問わない。
- 「切り抜いている」印は、キーウィを囲む角丸の輪郭（体と頭を含む楕円に近い path）の点線にする。
  - 点線は `stroke-dasharray` の破線で、`trace` が 0 → 1 の間に描かれていき、描き終わると流れ続ける。
  - 段階が `jump` になったら、点線と画面の中のキーウィを消す。
- 跳ぶ道筋は次のとおり。
  - 始点: 画面の中のキーウィの位置と大きさ。
  - 終点: スマホの右下の手前（着地。大きさ 1）。
  - 間は放物線で、真ん中で始点・終点より上を通る。
  - 動きは `mountKiwi` の `'hop'` を跳ぶ始まりで 1 回だけ渡し、位置は `popoutJumpPos` で毎フレーム `transform` を書き換える。
- 時刻は `mountKiwi` と同じく rAF のタイムスタンプの差で進める。`document.hidden` になったら `finish()` する（Review Focus 3）。
- `finish()` は最後の場面にして rAF を止める。
  - 最後の場面: 画面の中のキーウィと点線を消し、手前のキーウィを着地の位置で立たせる。
  - 2 回呼んでも同じ。home.js は写真を選んだとき、走らせる前に呼ぶ。
- 動きを減らす設定では、mount した時点で `finish()` と同じ状態にし、rAF を予約しない。

- [ ] **Step 1: テストを書く（`kiwi_selftest.html` に足す）**

```js
// 段階
eq(popoutState(0).phase, 'photo'); eq(popoutState(0).kiwiInPhone, true);
eq(popoutState(-1).phase, 'photo');
eq(popoutState(0.5).phase, 'trace'); near(popoutState(0.5).trace, 0);
near(popoutState(0.85).trace, 0.5);
eq(popoutState(1.2).phase, 'jump'); near(popoutState(1.2).jump, 0); eq(popoutState(1.2).kiwiInPhone, false);
near(popoutState(1.7).jump, 0.5);
eq(popoutState(2.2).phase, 'done'); eq(popoutState(99).phase, 'done');
eq(POPOUT_TIMES.done - POPOUT_TIMES.jump, KIWI_HOP_SECONDS);
// 跳ぶ道筋: 終点は大きさ 1、真ん中は両端より上（y が小さい）
near(popoutJumpPos(1).scale, 1);
ok(popoutJumpPos(0.5).y < Math.min(popoutJumpPos(0).y, popoutJumpPos(1).y));
ok(popoutJumpPos(0).scale < 1);
// スマホの SVG: 部品がそろっている
ok(phoneSvg({ ground: 'light' }).includes('data-part="phone-kiwi"'));
ok(phoneSvg({ ground: 'light' }).includes('data-part="outline"'));
// mountPopout（withFake で rAF を手で進める）
//  - 普通: 1.3 秒進めると画面の中のキーウィと点線が隠れ、kiwiEl が見えている。2.3 秒で kiwiEl が着地の位置（popoutJumpPos(1)）
//  - finish(): どの時点で呼んでも最後の場面になり、予約中の rAF が 0 本。2 回呼んでも例外が出ない
//  - reduced: mount 直後から最後の場面、rAF の予約 0 本
//  - document.hidden: true にして visibilitychange を送ると最後の場面、rAF 0 本
//  - destroy(): rAF 0 本、stage の中身が空
```
- 判定に使う `eq`・`near`・`ok` は、`kiwi_selftest.html` の既存の書き方に合わせる。
- 「最後の場面」は 3 つで判定する。
  - 画面の中のキーウィ（`[data-part="phone-kiwi"]`）が `display="none"` または `hidden`。
  - 点線も同じく消えている。
  - `kiwiEl` が見えている。

- [ ] **Step 2: テストが失敗することを確かめる**（`popout.js` がまだ無いので import で失敗し、`data-failures` が 0 でない、または読み込みエラー）

- [ ] **Step 3: `popout.js` を実装する**（上の Interfaces と決めたこと）

- [ ] **Step 4: 自己テストを通す**

  Run: 配信して `js/kiwi_selftest.html` を開き、`#summary` の `data-failures` を読む。
  Expected: `0`（既存の 46 件を含む）

- [ ] **Step 5: 書体の `--check` を通してコミット**
  - `--check` が失敗したら作り直す。
  - メッセージ「トップの演出のモジュール（スマホから切り抜かれて飛び出すキーウィ）」

---

### Task 3: トップの最初の画面を組み替えて演出をつなぐ

**Files:**
- Modify: `frontend/index.html`（`.start` の中だけ。`<head>` は触らない）
- Modify: `frontend/css/site.css`
- Modify: `frontend/css/tokens.css`（`--phone-frame` をライト・ダーク両方に足す）
- Modify: `frontend/js/home.js`

**Interfaces:**
- Consumes: Task 2 の `mountPopout(stage, { ground })` の戻り値 `{ kiwiEl, kiwi, finish, destroy }`。
- Keeps: `#start-zone`、`#start-input`、`#start-error` の id と、選択エリア・くわしく・エラーの動き。

**決めたこと:**
- `.start` の中に舞台 `<div class="start-stage" id="start-stage" aria-hidden="true"></div>` を置く。今の `<span id="start-kiwi">` と、そのふちに立たせる CSS は消す。
- 並びは CSS grid の `grid-template-areas` で切り替える。HTML の順は 見出し・説明・舞台・選択エリア・くわしく・エラー のままにする。
  - 860px 以上: 2 列。左の列は舞台で、右の列の高さいっぱいに置く。右の列は 見出し → 説明 → 選択エリア → くわしく。文字は左寄せ。
  - 860px 未満: 1 列。見出し → 舞台 → 説明 → 選択エリア → くわしく。文字は中央寄せ。
- 舞台の大きさは次のとおり。どちらも、着地したキーウィがスマホの右下の手前に重なって立つ分の幅をとる。
  - パソコン: スマホの高さ 420px。着地したキーウィは 200px（今と同じ）。
  - スマホ: スマホの高さ `min(30svh, 220px)`。キーウィは 110px。
- `home.js` の流れは次のとおり。
  - 今の `mountKiwi(kiwiEl, …)` を `mountPopout(stage, { ground })` に置き換える。ground はダークモードなら `'dark'`。
  - 写真・動画を選んだら、`finish()` → `kiwi.setPose('run')` → `kiwiEl.classList.add('is-running')` の順に呼ぶ。
  - `pageshow`（戻るボタン）では `is-running` を外して `kiwi.setPose('stand')`。演出はやり直さない。
- `.start .start-kiwi.is-running` の走り去る CSS は、`#start-kiwi`（`kiwiEl`）に効くように残す。`overflow-x: clip` も残す。

- [ ] **Step 1: 組み替えと演出のつなぎを実装する**

- [ ] **Step 2: 確かめる**
  Node + Playwright で index.html を開き、次を確かめる。
  - 1280×800 で、舞台が見出しより左にある（`stage.right <= h1.left`）。
  - 375×667 で、舞台が見出しの下・説明の上にあり、`.start-zone-title` の下端が 667 以内（Review Focus 1）。
  - 320・375・1280 の幅で、0.3 秒・1.5 秒・3 秒の各時点に `scrollWidth <= innerWidth`（Review Focus 4）。
  - 3 秒後に、画面の中のキーウィが消え、`#start-kiwi` が見えていて、着地の位置で舞台の中に収まっている。
  - `reducedMotion: 'reduce'` で開いた直後から、最後の場面になっている。
  - 1.5 秒の時点で `setInputFiles('#start-input', <kiwi-example-before.png の絶対パス>)` すると、app.html に移る。移る前に `#start-kiwi` に `is-running` が付く（Review Focus 2）。
  - 4 ページでコンソールエラーが 0 件。
  - ライト・ダーク × 375・1280 の 3 秒後のスクリーンショットと、1280 の 1.5 秒の時点のスクリーンショットを撮って目で見る。
    - スマホの枠が見えて浮いていないこと（Review Focus 5）。
    - キーウィが森の画面から出て、手前に立っていること。
  - `node scripts/contrast.mjs` → 0。

- [ ] **Step 3: 書体の `--check` を通してコミット**
  - メッセージ「トップの最初の画面を左右に分け、キーウィがスマホから飛び出す演出をつなぐ」

---

### Task 4: ドキュメントとキャッシュの版

**Files:**
- Modify: `frontend/README.md`（トップの構成、キーウィの表のホームの行、`popout.js`・`forest.js` のファイル一覧、キャッシュの節の版の例を `?v=1.8.7` / `1.8.7 → 1.8.8` に）
- Modify: `CLAUDE.md`（マスコットの段落に「トップの演出は `frontend/js/popout.js`。森の絵は `frontend/js/forest.js`」を 1 行）
- Modify: `frontend/` の `?v=1.8.6` 全部

- [ ] **Step 1: ドキュメントを直す**
- [ ] **Step 2: `?v=` を上げる**

  Run: `grep -rl "?v=1.8.6" frontend --include=*.html --include=*.js --include=*.css | xargs sed -i 's/?v=1.8.6/?v=1.8.7/g'; grep -rn "?v=1.8.6" frontend | grep -v README.md | wc -l`
  Expected: `0`

- [ ] **Step 3: 全体を確かめる**
  - 書体の `--check` が 0。
  - `contrast.mjs` が 0。
  - 自己テスト 2 種（`js/kiwi_selftest.html`、`js/video/selftest.html`）の `data-failures` が 0。
  - 4 ページでコンソールエラーが 0 件。
- [ ] **Step 4: コミット**
  - メッセージ「スマホから飛び出す演出のドキュメントと ?v=1.8.7」
