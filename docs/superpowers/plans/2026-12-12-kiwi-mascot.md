# キーウィのマスコット 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 確定したキーウィ（見た目・走り方）を JS の部品にして、ホーム・ロード中・切り抜きの例・ファビコンに出す。

**Architecture:** `frontend/js/kiwi.js` に、絵（SVG）と走りの計算（時刻 → 部品の位置）を純粋関数として置き、
画面はそれを `mountKiwi` で動かす。例の画像・動画・ファビコンは、同じ `kiwi.js` をブラウザで開くスクリプト（`scripts/kiwi/`）で書き出す。

**Tech Stack:** Vanilla JS（ES モジュール、ビルドなし）、SVG、`requestAnimationFrame`、Node + Playwright（書き出しと確認）、ffmpeg、ImageMagick

**Spec:** `docs/superpowers/specs/2026-12-12-kiwi-mascot-design.md`

## Global Constraints

- キーウィはしゃべらない。画面の文言・エラー文は 1 文字も変えない
- 色のある部分は HSL の S = 100%・L = 40〜90%、白目 `hsl(0 0% 100%)`・黒目 `hsl(0 0% 29%)` だけ S = 0。とがった角は作らない
- キーウィの色は `tokens.css` に入れない（ダークモードでも同じ色）
- キーウィの要素は飾り: `aria-hidden="true"`。読み上げは今の `role="status"` の文言のまま
- `prefers-reduced-motion: reduce` では走らせず、立ち姿で止める（まばたきもしない）
- 写真の「切り抜き中…」「切り抜きを更新中…」、動画の「切り抜きを計算中…」ではキーウィを出さない
- 例の「切り抜いた後」はオーナーが本番のアプリで作ったものをそのまま使う。手で作らない・直さない
- 新しい JS・CSS も `?v=` の版番号付きで読み込む。最後のタスクで全ファイルを `1.6.2` → `1.7.0` にそろえる（`frontend/README.md`「更新時のキャッシュ対策」）
- コメント・ドキュメントは日本語
- フロントのテストは `selftest.html` 方式（`frontend/js/video/selftest.html` と同じ形: `[名前, 実行, 期待値]` の表、`#summary` の `data-failures` に失敗件数）。
  ES モジュールなので `file://` では開けない。`python3 -m http.server 8123 -d frontend` で配信して Playwright の chromium で開く

## Review Focus

1. **画面が狭い（390px 幅）ときのホーム**: キーウィが「写真・動画を選んで始める」の文言や上の見出しに重ならないこと → Task 4 のスクリーンショット確認
2. **処理が速く終わる／連続する**: 状態表示がキーウィあり → なし → ありと短時間に切り替わっても、`mountKiwi` が二重に動いたり、消えたあとも `requestAnimationFrame` が回り続けたりしないこと → Task 2 のテスト `destroy で rAF が止まる`・`setPose を続けて呼んでも 1 本だけ`
3. **タブを裏に回す／書き出しを何分も待つ**: 見えない間は rAF が止まり、戻ると続きから動くこと → Task 2 のテスト `document.hidden の間は描かない`
4. **ダークモード**: キーウィが紺の地でも見えること（地面の影だけは地の色に合わせる）→ Task 2 の `shadowColor` のテスト、Task 5・6 のダークモードのスクリーンショット
5. **動画の書き出しの割合が戻る・飛ぶ**（ポーリングで progress が前より小さい値・null になる）: キーウィがメーターの外に出ない（0〜1 に丸める）→ Task 6 のテスト `meterX は 0〜1 に丸める`

---

## ファイルの構成

| ファイル | 役目 |
|---|---|
| Create `frontend/js/kiwi.js` | 見た目・走りの定数、`kiwiPose`・`kiwiSvg`（純粋関数）、`mountKiwi`（画面で動かす） |
| Create `frontend/css/kiwi.css` | キーウィの置き場の共通の見た目（大きさ・`aria-hidden` の要素の配置） |
| Create `frontend/js/kiwi_selftest.html` | `kiwi.js` の自己テスト |
| Modify `frontend/index.html`, `frontend/js/home.js`, `frontend/css/site.css` | ホームのキーウィ、例の差し替え |
| Modify `frontend/app.html`, `frontend/js/editor.js`, `frontend/css/style.css` | 写真のロード中 |
| Modify `frontend/video.html`, `frontend/js/video/preview.js`, `frontend/js/video/page.js`, `frontend/css/video.css`, `frontend/js/video/selftest.html` | 動画のロード中・書き出しのメーター |
| Create `scripts/kiwi/forest.js`, `scripts/kiwi/render.mjs`, `scripts/kiwi/README.md` | 森の背景と、例・ファビコンの書き出し |
| Create `frontend/assets/kiwi-example-before.png`, `frontend/assets/kiwi-example-before.mp4`, ファビコン一式 | 書き出した成果物（git に入れる） |
| Modify `.gitignore`, `frontend/README.md`, `CLAUDE.md` | assets を git 管理に、ドキュメント |

---

### Task 1: `kiwi.js` の絵と走りの計算（純粋関数）

**Files:**
- Create: `frontend/js/kiwi.js`
- Test: `frontend/js/kiwi_selftest.html`

**Interfaces:**
- Produces:
  - `export const KIWI_RUN` — 下の走りの値（オブジェクト、凍結）
  - `export const KIWI_VIEWBOX = '20 20 340 270'` — その場で描くときの表示範囲（立ち姿・走りとも同じ。足元の影と土ぼこりまで入る）
  - `export function kiwiPose(t: number, run = KIWI_RUN): Pose` — `Pose = { bodyY, sx, sy, lean, headY, headRot, tail, feet: [{x,y,rot},{x,y,rot}], up, blink }`（`blink` は目の閉じ具合 0〜1）
  - `export function kiwiSvg({ pose = 'stand', t = 0, facing = 1, ground = 'light' } = {}): string` — その時刻の姿の `<svg>` 文字列。`pose` は `'stand' | 'run'`、`facing` は `1`（右向き）か `-1`（左向き）、`ground` は影の色（`'light' | 'dark'`）。部品の `<g>` に `data-part="upper|head|tail|foot0|foot1|seam|eye|dust|shadow"` を付ける（Task 2 が書き換える）

- [ ] **Step 1: 自己テストのページを作り、失敗するテストを書く**（`frontend/js/video/selftest.html` の形を写す）

```js
import { KIWI_RUN, KIWI_VIEWBOX, kiwiPose, kiwiSvg } from './kiwi.js?v=1.6.2';
const cases = [
  ['走りの値はオーナーが決めたもの', () => KIWI_RUN,
    { cycle: 0.42, bounce: 7, squash: 1, lean: 11, rock: 1, headBob: 4, headLag: 25, tailWag: 7,
      stride: 54, lift: 24, toe: 16, dust: true, shadowOn: true, blink: true }],
  ['t=0 は着地: 体は地面の高さ', () => kiwiPose(0).bodyY, 0],
  ['1/4 周期で体がいちばん高い', () => Math.round(kiwiPose(KIWI_RUN.cycle / 4).bodyY), -7],
  ['前のめりは 11° を中心に ±1°', () => [0, 0.1, 0.2, 0.3].every(t => Math.abs(kiwiPose(t).lean - 11) <= 1), true],
  ['足は地面より下に行かない', () => Array.from({ length: 50 }, (_, i) => kiwiPose(i * 0.01)).every(p => p.feet.every(f => f.y <= 250)), true],
  ['2 本の足は逆の位相（片方が上がると片方は地面）', () => { const p = kiwiPose(KIWI_RUN.cycle / 4); return [p.feet[0].y < 250, p.feet[1].y === 250]; }, [true, true]],
  ['まばたきは 2.6 秒ごとの 0.14 秒だけ', () => [kiwiPose(0.07).blink > 0.9, kiwiPose(1).blink, kiwiPose(2.67).blink > 0.9], [true, 0, true]],
  ['同じ時刻なら同じ SVG（書き出しが毎回同じになる）', () => kiwiSvg({ pose: 'run', t: 1.234 }) === kiwiSvg({ pose: 'run', t: 1.234 }), true],
  ['SVG に NaN が混ざらない', () => ['stand', 'run'].some(p => [0, 0.21, 3.3].some(t => kiwiSvg({ pose: p, t }).includes('NaN'))), false],
  ['体の色・くちばしの色・境目の線の色', () => ['hsl(194 100% 68%)', 'hsl(32 100% 66%)', 'hsl(200 100% 61%)'].every(c => kiwiSvg().includes(c)), true],
  ['表示範囲は固定', () => kiwiSvg().includes(`viewBox="${KIWI_VIEWBOX}"`), true],
  ['飾りなので aria-hidden', () => kiwiSvg().includes('aria-hidden="true"'), true],
  ['立ち姿は時刻で体が動かない（まばたきだけ）', () => kiwiSvg({ t: 0.5 }) === kiwiSvg({ t: 1.5 }), true],
  ['左向きは左右反転の transform が付く', () => kiwiSvg({ facing: -1 }).includes('scale(-1 1)'), true],
  ['土ぼこりは着地の直後だけ（t=0.05 で出て、着地から 0.42 秒を過ぎた粒は消える）', () => [kiwiSvg({ pose: 'run', t: 0.05 }).includes('hsl(40 100% 88%)'), kiwiSvg({ pose: 'stand', t: 0.05 }).includes('hsl(40 100% 88%)')], [true, false]],
  ['紺の地では影を暗い色に', () => [kiwiSvg({ ground: 'dark' }).includes('hsl(222 100% 12%)'), kiwiSvg().includes('hsl(214 100% 88%)')], [true, true]],
];
```

- [ ] **Step 2: 失敗を確かめる**

Run: `python3 -m http.server 8123 -d frontend` を裏で動かし、Playwright で `http://localhost:8123/js/kiwi_selftest.html` を開いて `#summary` の `data-failures` を読む
Expected: `kiwi.js` が無いので読み込みエラー（または全件 NG）

- [ ] **Step 3: `frontend/js/kiwi.js` を書く**

絵の座標は確定版（ブレインストーミングの `kiwi-final.svg`）をそのまま使う:

| 部品 | 値 |
|---|---|
| 体 | 円 `cx=150 cy=150 r=77`、`hsl(194 100% 68%)` |
| 頭 | 円 `cx=227.2 cy=101.8 r=40`、同じ色。体の後に描く |
| 境目の線 | 頭と同じ円を `stroke="hsl(200 100% 61%)" stroke-width="6" fill="none"` で、体の円で切り抜いて（`clipPath`）頭の下に描く（見える太さは 3） |
| しっぽ | 円 3 つ `(65.2,156.7,r13.5)` `(71.9,137.8,r10.8)` `(71.9,175.6,r10.8)`、体の色、体の前に描く（体の後ろに隠れる）。揺れの中心 `(84,157)` |
| 毛の流れ | 体の円で切り抜き、`stroke="hsl(194 100% 78%)" stroke-width="7" stroke-linecap="round"`: `M96.8 133.1 q26.3 -13.7 52.5 0` / `M94.5 158.5 q31.6 -13.7 63.3 0` / `M96.8 183.9 q26.3 -13.7 52.5 0` |
| くちばし | `M256.1 119.8 L323.1 149.5 L262.4 108.5 Z`、`fill`・`stroke` とも `hsl(32 100% 66%)`、`stroke-width="7" stroke-linejoin="round"` |
| 目 | 白 `(237.2,97,r12)`・黒 `(240.4,97.8,r7.2)`・光 `(242.8,94.6,r2.5)`。閉じ具合 `b` は `translate(0, 97·b) scale(1, 1−b)`、`b>0.85` は閉じた目（`> ` の形の線） |
| 靴（足） | 足の点を原点に: 角の丸い四角 `x=-7.2 y=-14.4 w=14.4 h=14.4 rx=5.4` ＋ だ円 `cx=9 cy=-4 rx=9 ry=4.5`、`hsl(32 100% 66%)` |
| 立ち姿の足の点 | `(108.4, 240.6)` と `(164.4, 250.9)` |
| 地面・付け根 | `GROUND=250`、付け根の x `HIPS=[122,166]`、つぶれ・前のめりの中心 `PIVOT=(150,227)` |
| 地面の影 | だ円 `cx=150 cy=253 ry=7`、`rx = 70 − 22·up`。色は `light: hsl(214 100% 88%)`／`dark: hsl(222 100% 12%)` |
| 土ぼこり | `hsl(40 100% 88%)` |

走りの値（`KIWI_RUN`、オーナー確定）: `{ cycle: 0.42, bounce: 7, squash: 1, lean: 11, rock: 1, headBob: 4, headLag: 25, tailWag: 7, stride: 54, lift: 24, toe: 16, dust: true, shadowOn: true, blink: true }`

`kiwiPose` の計算（ブレインストーミングの「走り方ラボ」と同じ式。オーナーはこの式で動きを決めたので変えない）:

```js
const u = (t / run.cycle) * 2 * Math.PI;        // 奥の足の位相。手前の足は +π
const up = Math.sin(u) ** 2;                    // 0 = 着地、1 = いちばん高い
const contact = Math.cos(u) ** 2;
const lagU = u - (run.headLag / 100) * 1.6;
const sq = (run.squash / 100) * contact ** 6, st = (run.squash / 100) * 0.5 * up ** 2;
bodyY = -run.bounce * up;  sx = 1 + sq * 0.9 - st * 0.5;  sy = 1 - sq + st;
lean = run.lean + run.rock * Math.sin(u);
headY = run.headBob * Math.sin(2 * lagU);  headRot = (run.headBob / 3) * Math.sin(2 * lagU + 0.6);
tail = run.tailWag * Math.sin(2 * u - 1.8);
feet[k]: v = u + k * Math.PI; air = max(0, sin v);
         x = HIPS[k] - cos(v) * stride / 2;  y = GROUND - air * lift;
         rot = -toe * sin(2v) * (air > 0 ? 1 : 0.15)
blink: s = t % 2.6; s < 0.14 ? sin(s / 0.14 * π) : 0   （run.blink が false なら 0）
```

部品の `transform`（上の `<g data-part>` に付ける）:
- `upper`（しっぽ・体・境目・頭をまとめた群）: `translate(0 bodyY) rotate(lean 150 227) translate(150 227) scale(sx sy) translate(-150 -227)`
- `head`: `translate(0 headY) rotate(headRot 227.2 141.8)`、`seam`: `translate(0 headY)`（線は頭に付いて動く）
- `tail`: `rotate(tail 84 157)`、`foot0/1`: `translate(x y) rotate(rot)`
- 立ち姿（`pose:'stand'`）は上の値を全部 0・足は立ち姿の点・土ぼこりなし。まばたきだけ時刻で動く
- 土ぼこり: 着地の時刻 `k · cycle/2` から 0.42 秒間、後ろ足の後ろ（`x = HIPS[k が偶数なら 1, 奇数なら 0] − stride/2 − 6`）に、丸 3 つ `[dx,dy,r0] = [0,0,5] [−10,−4,4] [−4,−9,3.5]` を `x−26p`・`y−8p`・`r0+7p`・不透明度 `0.85(1−p)` で（`p = 経過/0.42`）
- 左向き（`facing:-1`）: 全体を `<g transform="translate(380 0) scale(-1 1)">` で包む（表示範囲 `20〜360` の中心 190 で折り返す）

- [ ] **Step 4: 通ることを確かめる**

Run: Step 2 と同じ
Expected: `data-failures="0"`

- [ ] **Step 5: 見た目の確認**: Playwright で `kiwiSvg()` と `kiwiSvg({pose:'run', t:0.1})` を 2 倍で描いたスクリーンショットを撮り、ブレインストーミングの `kiwi-final.png` と見比べて形・色が同じこと

- [ ] **Step 6: Commit**

```bash
git add frontend/js/kiwi.js frontend/js/kiwi_selftest.html
git commit -m "feat(frontend): キーウィの絵と走りを JS の部品にする"
```

---

### Task 2: `mountKiwi`（画面で動かす）

**Files:**
- Modify: `frontend/js/kiwi.js`
- Create: `frontend/css/kiwi.css`
- Test: `frontend/js/kiwi_selftest.html`

**Interfaces:**
- Consumes: Task 1 の `kiwiSvg`・`kiwiPose`
- Produces: `export function mountKiwi(container: HTMLElement, { pose = 'stand', facing = 1, ground = 'light' } = {}): { setPose(pose: 'stand'|'run'): void, destroy(): void }`
  - `container` の中に `kiwiSvg` の結果を 1 回だけ入れ、毎フレームは `data-part` の要素の `transform`（と目・土ぼこり・影の中身）だけを書き換える
  - CSS クラス: 置き場に `.kiwi` を付ける（`kiwi.css` で `display:inline-block; line-height:0`、中の `svg` は `width:100%; height:auto`）。大きさは呼ぶ側の CSS で幅を決める

- [ ] **Step 1: 失敗するテストを足す**（`kiwi_selftest.html`。rAF を偽物にして確かめる: テストの前に `window.requestAnimationFrame` / `cancelAnimationFrame` を、呼ばれた回数を数える関数に差し替える）
  - `mountKiwi は svg を 1 つ入れ、aria-hidden` → `container.querySelectorAll('svg').length === 1`
  - `setPose を続けて呼んでも 1 本だけ` → 立ち姿もまばたきのために rAF を 1 本回す。`run` も 1 本。`setPose('run')` を 3 回続けて呼んでも、予約中の rAF は 1 本
  - `destroy で rAF が止まる` → `destroy()` の後に偽の rAF を進めても `transform` が変わらない・`container` が空
  - `document.hidden の間は描かない` → `Object.defineProperty(document, 'hidden', { value: true, configurable: true })` の間はフレームを進めても `transform` が変わらない。`false` に戻して `visibilitychange` を送ると再開
  - `prefers-reduced-motion では止まる` → `matchMedia` を `reduce` に差し替えて `mountKiwi(el, {pose:'run'})` しても rAF を予約しない・立ち姿のまま
  - `shadowColor`: `mountKiwi(el, {ground:'dark'})` の影の `fill` が `hsl(222 100% 12%)`

- [ ] **Step 2: 失敗を確かめる**（Task 1 と同じ方法）。Expected: 足したテストが NG

- [ ] **Step 3: `mountKiwi` を書く**
  - 時刻は `performance.now()` から。`setPose('run')` に切り替えた時刻を `t=0` にする（いつも着地から走り出す）
  - 画面外で止めるのは `IntersectionObserver`（`isIntersecting` が false の間は rAF を予約しない）
  - `kiwi.css` を `index.html`・`app.html`・`video.html` の `<head>` に `?v=1.6.2` 付きで足す

- [ ] **Step 4: 通ることを確かめる** — `data-failures="0"`

- [ ] **Step 5: Commit**

```bash
git add frontend/js/kiwi.js frontend/css/kiwi.css frontend/js/kiwi_selftest.html frontend/*.html
git commit -m "feat(frontend): キーウィを画面で動かす mountKiwi（見えない間・動きを減らす設定では止める）"
```

---

### Task 3: `frontend/assets` を git で管理する

**Files:**
- Modify: `.gitignore`, `frontend/README.md`

- [ ] **Step 1: `.gitignore` の `/frontend/assets` の 1 行を置き換える**（設計 §3.5 のとおり）

```gitignore
# frontend/assets は git で管理する。入れないもの（実在の写真を使った昔の例）だけを外す
/frontend/assets/before.png
/frontend/assets/after1.png
/frontend/assets/example-video-*.mp4
# *.mp4 は全体で外しているが、キーウィの例の動画は入れる（1 本 2MB まで）
!/frontend/assets/kiwi-example-*.mp4
```

- [ ] **Step 2: 確かめる**

Run: `mkdir -p frontend/assets && touch frontend/assets/{info.svg,before.png,kiwi-example-before.mp4,example-video-before.mp4} && git status --short --ignored frontend/assets; rm frontend/assets/{info.svg,before.png,kiwi-example-before.mp4,example-video-before.mp4}`
Expected: `info.svg` と `kiwi-example-before.mp4` は `??`（管理対象）、`before.png` と `example-video-before.mp4` は `!!`（外れている）

- [ ] **Step 3: `frontend/README.md` の `assets/ 画像` の説明に、git で管理していること・入れないもの・アイコン等はオーナーが手元から足すことを書く**

- [ ] **Step 4: Commit**

```bash
git add .gitignore frontend/README.md
git commit -m "chore: frontend/assets を git で管理する（実在の写真を使った昔の例だけ外す）"
```

- [ ] **Step 5: オーナーへの依頼を最終報告に入れる**: 手元の `frontend/assets/` の `info.svg`・`warning.svg`・`danger.svg`・`success.svg`・`X.svg`・`og.png` をコミットしてもらう（この環境には無い。ファビコンは Task 8 で作り直すので不要）

---

### Task 4: ホームのキーウィ

**Files:**
- Modify: `frontend/index.html`, `frontend/js/home.js`, `frontend/css/site.css`

**Interfaces:**
- Consumes: Task 2 の `mountKiwi`

- [ ] **Step 1: `index.html` の `#start-zone` の直前（同じ親の中）に置き場 `<span class="start-kiwi kiwi" id="start-kiwi" aria-hidden="true"></span>` を足す**。`site.css` で枠の上のふちの右寄りに、枠に乗って立っているように置く（幅の目安 72px。390px 幅でも見出し・枠の文言に重ならない位置）。`.start-zone` に `position:relative` が要るなら付ける

- [ ] **Step 2: `home.js` で `mountKiwi(document.getElementById('start-kiwi'), { pose: 'stand' })`**。`start()` で `zone.classList.add('is-busy')` と同時に `kiwi.setPose('run')` と、置き場に `is-running` クラス（CSS の `transition: transform 0.6s ease-in` で右へ `translateX(120vw)`）。`pageshow` で `is-busy` を外すところで、`setPose('stand')` と `is-running` も外す

- [ ] **Step 3: 確かめる**（Playwright、`http.server` で配信）
  - 390px と 1280px の幅、明るい／ダークモード（`colorScheme: 'dark'`）でホームのスクリーンショットを 2 倍で撮り、キーウィが文言に重なっていないこと
  - 写真を 1 枚 `setInputFiles` で選ぶと、移動の前に `#start-kiwi` に `is-running` が付くこと（`page.route('**/app.html', r => r.abort())` で移動を止めて確かめる）
  - `reducedMotion: 'reduce'` のとき、選んでも置き場が動かない（`is-running` の CSS を `@media (prefers-reduced-motion: reduce)` で無効にする）

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html frontend/js/home.js frontend/css/site.css
git commit -m "feat(frontend): ホームの選択エリアにキーウィを立たせ、選ぶと走り出す"
```

---

### Task 5: 写真のロード中

**Files:**
- Modify: `frontend/app.html`, `frontend/js/editor.js`, `frontend/css/style.css`

**Interfaces:**
- Consumes: Task 2 の `mountKiwi`
- Produces: `editor.js` の内部関数 `setStatus(text: string, { kiwi = false } = {})`

- [ ] **Step 1: `app.html` の `#edit-status` の直前に `<span class="edit-kiwi kiwi" aria-hidden="true" hidden></span>` を足す**。`.edit-status` は `:empty` で隠しているので、キーウィを `.edit-status` の中に入れない（中に入れると空でなくなり、`textContent` の書き換えで消える）。`style.css` で帯の左端に重ねる（幅 48px 目安、帯の高さに合わせる）

- [ ] **Step 2: `setStatus` に `{ kiwi }` を足し、キーウィありで呼ぶのは次の 4 つだけ**（文言は変えない）:
  `'画像を読み込み中…'`、`'保存用の画像を作成中…（元の解像度で作るので少し時間がかかります）'`、`'ダウンロード準備中…'`、`'時間が経ったため、写真を送り直しています…'`。
  `'切り抜き中…'`・`'切り抜きを更新中…'`・`'切り抜きが終わってからタップしてください'`・空文字はキーウィなし。
  キーウィありで `hidden` を外して `setPose('run')`、なしで `hidden` を付けて `setPose('stand')`（`mountKiwi` は最初に 1 回だけ）

- [ ] **Step 3: 確かめる**（Playwright。API は `page.route` で偽の応答。`/upload` などは数秒遅らせて返す）
  - 画像を開いた直後: `.edit-kiwi` が見えていて、`#edit-status` が `画像を読み込み中…`
  - 画像の上をタップして `切り抜き中…` の間: `.edit-kiwi` が `hidden`
  - 保存を押した後: `.edit-kiwi` が見えている
  - 明るい／ダークモードで、読み込み中のスクリーンショット（390px・1280px）

- [ ] **Step 4: Commit**

```bash
git add frontend/app.html frontend/js/editor.js frontend/css/style.css
git commit -m "feat(frontend): 写真の読み込み・保存の待ち時間にキーウィを走らせる"
```

---

### Task 6: 動画のロード中と、書き出しのメーター

**Files:**
- Modify: `frontend/video.html`, `frontend/js/video/preview.js`, `frontend/js/video/page.js`, `frontend/css/video.css`
- Test: `frontend/js/video/selftest.html`

**Interfaces:**
- Consumes: Task 2 の `mountKiwi`
- Produces: `export function meterX(progress: number | null): number | null` を `frontend/js/video/messages.js` に（メーター上のキーウィの位置 0〜1。割合が分からないときは `null` = その場で走る）

- [ ] **Step 1: `selftest.html` に失敗するテストを足す**

```js
['meterX は割合をそのまま', () => meterX(0.37), 0.37],
['meterX は 0〜1 に丸める', () => [meterX(-0.2), meterX(1.4)], [0, 1]],
['meterX は割合が分からないとき null', () => [meterX(null), meterX(undefined), meterX(NaN)], [null, null, null]],
```

- [ ] **Step 2: 失敗を確かめる**（`http://localhost:8123/js/video/selftest.html`）

- [ ] **Step 3: 実装**
  - プレビュー（`preview.js`）: `setStatus(text, tone, { kiwi })` にする。キーウィありは `'切り抜きの準備中です。終わるとタップできるようになります'` と `'プレビューを準備し直しています…'` だけ。`'切り抜きを計算中…'` はなし。置き場は `video.html` の `.edit-status`（l.100）の直前に `.edit-kiwi` と同じ作りで足す
  - 書き出し（`page.js` の `showPhase`）: `.vmeter`（l.124 付近）の上に `<span class="vmeter-kiwi kiwi" aria-hidden="true">` を足し、書き出しの間（`queued`〜`finishing`）は走らせる。`tracking` の間は `meterX(progress)` の位置（`left: calc(x * (100% − キーウィの幅))`、`transition: left 0.5s linear`）、それ以外はメーターの左端でその場で走る。`done`・`failed`・`lost` で隠して `setPose('stand')`

- [ ] **Step 4: 通ることを確かめる** — selftest が全件 OK。Playwright で `/video-jobs` 系を `page.route` の偽の応答にして、`tracking` の progress を 0.2 → 0.6 → 0.5 → 1.0 と返し、キーウィの `left` が増えて 0.5 でも外に出ないこと。390px・1280px、明るい／ダークでスクリーンショット

- [ ] **Step 5: Commit**

```bash
git add frontend/video.html frontend/js/video/preview.js frontend/js/video/page.js frontend/js/video/messages.js frontend/css/video.css frontend/js/video/selftest.html
git commit -m "feat(frontend): 動画の準備と書き出しの待ち時間にキーウィを走らせる（書き出しはメーターの上を進む）"
```

---

### Task 7: 森の背景と、例の「切り抜く前」の書き出し

**Files:**
- Create: `scripts/kiwi/forest.js`, `scripts/kiwi/render.mjs`, `scripts/kiwi/README.md`
- Create: `frontend/assets/kiwi-example-before.png`, `frontend/assets/kiwi-example-before.mp4`

**Interfaces:**
- Consumes: Task 1 の `kiwiSvg`、`KIWI_RUN`
- Produces:
  - `scripts/kiwi/forest.js`: `export function forestSvg({ width, height, layer }: { width: number, height: number, layer: 'back' | 'front' }): string`（キーウィの後ろに描く層と、手前に少し重なる草の層）
  - `scripts/kiwi/render.mjs`: `node scripts/kiwi/render.mjs <photo|video|favicon>`。`http.server` を自分で立て、Playwright のページで `kiwi.js` と `forest.js` を import して描く

- [ ] **Step 1: `forest.js` を書く**: 絵の決まり（Global Constraints）を守り、木（幹は角の丸い四角、葉は丸の集まり）・シダ（角の丸い三角の列）・草（丸い先の細長い形）・地面を置く。空色の物（花や鳥ではない小物: 例 青い実）と、オレンジの物（キノコ）を少し混ぜる。色は S=100・L=40〜90。乱数を使うなら種を固定した自前の乱数（毎回同じ絵）

- [ ] **Step 2: 写真の例**: 横 1200 × 縦 900 で、`forestSvg(back)` → 立ち姿の `kiwiSvg()`（中央やや左、高さの 45% くらい）→ `forestSvg(front)`（キーウィの足元に草が少し重なる）を 1 枚の PNG に → `frontend/assets/kiwi-example-before.png`

- [ ] **Step 3: オーナーに見せて確認をもらう**（設計 §6）。PNG を送り、森の見た目で直すところを聞く。直しがあれば Step 1 に戻る。**確認が取れるまで Step 4 に進まない**

- [ ] **Step 4: 動画の例**: 横 1280 × 縦 720、30fps、5 秒（150 コマ）。キーウィは `pose:'run'`、`t = コマ / 30`。横の位置は、1 コマ目で体の前半分が左端から見えている所（キーウィの x 座標の左端が画面の左端より体の半分ぶん外）から、最後のコマで右端の外に完全に出る所まで、等速で動かす（設計 §3.3）。コマを PNG で書き出し、`ffmpeg -framerate 30 -i %04d.png -c:v libx264 -pix_fmt yuv420p -crf 28 -movflags +faststart` で MP4 に → `frontend/assets/kiwi-example-before.mp4`

- [ ] **Step 5: 確かめる**
  - `ffprobe` で 1280×720・30fps・150 フレーム・5.0 秒、`ls -l` で 2MB 以下（超えたら `-crf` を上げる）
  - 1 コマ目の PNG で、キーウィの体が左端に見えていること（目で確認し、スクリーンショットを残す）
  - 同じコマンドを 2 回動かして、PNG がバイト単位で同じこと（`sha256sum`）

- [ ] **Step 6: `scripts/kiwi/README.md` に、動かし方（Playwright・ffmpeg・ImageMagick が要る）と、「切り抜いた後」はオーナーが本番のアプリで作ること（動画は全体を範囲にする）を書く**

- [ ] **Step 7: Commit**

```bash
git add scripts/kiwi frontend/assets/kiwi-example-before.png frontend/assets/kiwi-example-before.mp4
git commit -m "feat(scripts): 森の背景とキーウィの例（切り抜く前）を書き出すスクリプト"
```

---

### Task 8: ファビコン

**Files:**
- Modify: `scripts/kiwi/render.mjs`
- Create/Replace: `frontend/favicon.ico`, `frontend/assets/favicon-48.png`, `frontend/assets/favicon-192.png`, `frontend/assets/apple-touch-icon.png`, `frontend/video-favicon.png`

- [ ] **Step 1: `render.mjs favicon` を足す**: キーウィの頭（頭の丸・目・くちばし）だけを、くちばしの先まで入る正方形に切り出して描く。透明の背景で 16・32・48・192 の PNG。`apple-touch-icon.png` は 180、明るい背景 `hsl(214 100% 95%)` の角の丸い四角の上（iOS が透明を黒く塗るため）。動画用 `video-favicon.png` は 32 で、頭の右下に小さなオレンジ `hsl(32 100% 50%)` の再生マーク（角の丸い三角）。`favicon.ico` は `convert 16.png 32.png 48.png favicon.ico`

- [ ] **Step 2: 確かめる**: `file frontend/favicon.ico` が `3 icons, 16x16 ... 32x32 ... 48x48`、各 PNG のサイズが合っていること。16px の PNG を 8 倍に拡大したスクリーンショットで、目とくちばしが見分けられること

- [ ] **Step 3: Commit**

```bash
git add scripts/kiwi/render.mjs frontend/favicon.ico frontend/video-favicon.png frontend/assets/favicon-48.png frontend/assets/favicon-192.png frontend/assets/apple-touch-icon.png
git commit -m "feat(frontend): ファビコンをキーウィの頭にする（動画の画面は再生マーク付き）"
```

---

### Task 9: 版番号・ドキュメント

**Files:**
- Modify: `frontend/**/*.html`, `frontend/**/*.js`（`?v=`）、`frontend/README.md`, `CLAUDE.md`

- [ ] **Step 1: 全ファイルの `?v=1.6.2` を `?v=1.7.0` に**: `grep -rl "?v=1.6.2" frontend | xargs sed -i 's/?v=1.6.2/?v=1.7.0/g'`、`frontend/README.md` の例の番号も

- [ ] **Step 2: 確かめる**: `grep -rn "?v=1\.6\.2" frontend` が 0 件。`kiwi_selftest.html` と `video/selftest.html` が全件 OK。ホーム・写真・動画の 3 画面を Playwright で開いて、console にエラーが無い

- [ ] **Step 3: ドキュメント**: `frontend/README.md` に `kiwi.js`（何をする部品か、`mountKiwi` の使い方、キーウィを出す・出さない場所の表）を、`CLAUDE.md` の「ディレクトリ構成」のあとあたりに 1〜2 行（キーウィは `js/kiwi.js`、例と ファビコンは `scripts/kiwi/` で書き出す、assets は git 管理）を足す

- [ ] **Step 4: Commit**

```bash
git add -A frontend CLAUDE.md
git commit -m "chore(frontend): 版番号を 1.7.0 にし、キーウィの部品をドキュメントに書く"
```

---

### Task 10: 例の差し替え（オーナーが「切り抜いた後」を用意してから）

**Files:**
- Modify: `frontend/index.html`, `frontend/README.md`
- Add（オーナーが用意）: `frontend/assets/kiwi-example-after.webp`, `frontend/assets/kiwi-example-after.mp4`

- [ ] **Step 1: オーナーに依頼する**: 本番のアプリで `kiwi-example-before.png` を切り抜いて保存した WebP と、`kiwi-example-before.mp4` を**全体の範囲で**切り抜いて書き出した動画を、上の名前で置いてもらう。**届くまでこのタスクは止める**

- [ ] **Step 2: 届いたものを確かめる**: 動画の長さが before と同じ（`ffprobe` の duration の差が 0.1 秒以内）、2MB 以下。手で加工していないか（オーナーに確認済みのものだけ使う）

- [ ] **Step 3: `index.html` の例を差し替える**: `assets/before.png` → `assets/kiwi-example-before.png`、`assets/after1.png` → `assets/kiwi-example-after.webp`、`example-video-before/after.mp4` → `kiwi-example-before/after.mp4`。`alt`・`aria-label` を「森の中のキーウィ」「切り抜き後: キーウィだけが残り、背景が透明になった絵」「森の中を走るキーウィの動画」「切り抜き後の動画: キーウィだけが残り、背景が単色に置き換わっている」に。`frontend/README.md` の例の説明も直す

- [ ] **Step 4: 確かめる**: ホームを Playwright で開き、画像 2 枚・動画 2 本が読み込まれ（`naturalWidth > 0`・`readyState >= 2`）、動画の前後の再生位置の差が 0.15 秒以内に保たれること。390px・1280px のスクリーンショット

- [ ] **Step 5: Commit**

```bash
git add frontend/index.html frontend/README.md frontend/assets/kiwi-example-after.webp frontend/assets/kiwi-example-after.mp4
git commit -m "feat(frontend): ホームの切り抜きの例をキーウィに差し替える"
```
