// トップの演出: スマホに映った森の写真から、キーウィだけが切り抜かれて飛び出し、手前に着地して立つ（全部で 3 秒、1 回だけ）。
// 時刻 → 段階（popoutState）・跳ぶ道筋（popoutJumpPos）・スマホの絵（phoneSvg）は純粋関数。画面で動かす mountPopout だけが DOM を触る。
// 飛び出したキーウィは kiwi.js の mountKiwi で動かす（跳ぶ間は 'hop'、その後は自分で 'stand' に戻る）。
// 立った後は、触ると（マウスを乗せる・押す）くすぐったがる（kiwi.js の 'tickle'）。触れるのはキーウィの形の上だけ。
// 色はスマホの枠だけ tokens.css の変数（--phone-frame・--surface）。画面の中は写真なので森・キーウィの色のまま。
import { KIWI_HOP_SECONDS, kiwiSvg, mountKiwi } from './kiwi.js?v=1.15.0';
import { forestSvg } from './forest.js?v=1.15.0';

// 各段階が始まる秒（写真 0〜0.6、点線 0.6〜2.0、跳ぶ 2.0〜3.0、以後は立つ）
export const POPOUT_TIMES = Object.freeze({ trace: 0.6, jump: 2.0, done: 2.0 + KIWI_HOP_SECONDS });

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const f = (n) => Math.round(n * 100) / 100;

// 時刻 t 秒 → 段階。trace = 点線の進み、jump = 跳ぶ進み（どちらも 0〜1）
export function popoutState(t) {
  const { trace, jump, done } = POPOUT_TIMES;
  const phase = t < trace ? 'photo' : t < jump ? 'trace' : t < done ? 'jump' : 'done';
  return {
    phase,
    trace: clamp01((t - trace) / (jump - trace)),
    jump: clamp01((t - jump) / (done - jump)),
    kiwiInPhone: t < jump,
  };
}

// ---- 配置（舞台 .start-stage の幅・高さに対する割合。舞台は正方形）----
// スマホの絵: 枠の太さ 24、画面 600×1000（SVG の単位）
const FRAME = 24;
const SCREEN = { w: 600, h: 1000 };
const PHONE_VB = { w: SCREEN.w + FRAME * 2, h: SCREEN.h + FRAME * 2 };
// 画面の中のキーウィ: 表示範囲 340×270 を表示幅 300 に。体の見えている部分の中心（x=188.5）を横 50%、足の裏（y=250）を高さ 0.89 に
const KIWI_BOX = { x: 20, y: 20, w: 340, h: 270 };
const IN_K = 300 / KIWI_BOX.w;
const IN_X = SCREEN.w * 0.5 - (188.5 - KIWI_BOX.x) * IN_K;
const IN_Y = SCREEN.h * 0.89 - (250 - KIWI_BOX.y) * IN_K;
// スマホは舞台の左に、高さ 92%
const PHONE = { x: 0.04, y: 0.02, h: 0.92 };
PHONE.w = (PHONE.h * PHONE_VB.w) / PHONE_VB.h;
// 着地した手前のキーウィ（大きさ 1）: 幅 40%、スマホの右下に少し重ねて、足の裏を舞台の下のふち近くに
const LAND = { x: 0.5, w: 0.4 };
LAND.h = (LAND.w * KIWI_BOX.h) / KIWI_BOX.w;
LAND.y = 1 - LAND.h;
// 跳ぶ始点 = 画面の中のキーウィ（同じ大きさ・同じ位置）
const toStage = (px, py) => ({
  x: PHONE.x + ((FRAME + px) / PHONE_VB.w) * PHONE.w,
  y: PHONE.y + ((FRAME + py) / PHONE_VB.h) * PHONE.h,
});
const START = { ...toStage(IN_X, IN_Y), scale: ((KIWI_BOX.w * IN_K) / PHONE_VB.w) * PHONE.w / LAND.w };
const ARC = 0.25; // 放物線の高さ（舞台の高さに対する割合）

// 跳ぶ進み p（0〜1）→ 手前のキーウィの左上の位置（舞台に対する割合）と大きさ（着地 = 1）
export function popoutJumpPos(p) {
  const q = clamp01(p);
  const e = q * (2 - q); // 横は少しだけ減速
  return {
    x: START.x + (LAND.x - START.x) * e,
    y: START.y + (LAND.y - START.y) * q - ARC * 4 * q * (1 - q),
    scale: START.scale + (1 - START.scale) * q,
  };
}

// キーウィを囲む角丸の輪郭（キーウィの表示範囲の座標。体・頭・くちばし・尻尾・足が入る）
const OUTLINE_D = 'M40 160 C40 70 140 40 210 50 C280 55 340 120 335 160 C330 230 260 265 180 265 C100 265 40 235 40 160 Z';
const DASH = '40 28'; // 破線（pathLength=1000 に対する長さ）

// 触れる範囲: 立ち姿のキーウィの形（体・頭・くちばし・足）より少しだけ大きい（キーウィの表示範囲の座標）。
// 動く部品に付けると、動くたびにマウスが外れて入り直し、乗せているだけでくり返し反応するので、動かない透明の形にする
const HIT_D = 'M50 157 C50 100 95 66 150 66 C168 66 180 70 190 75 C198 62 212 54 228 54 C252 54 272 70 275 96 L332 146 C336 156 326 162 316 158 L262 138 C254 144 246 148 238 149 C240 186 222 214 200 226 L200 260 L88 260 L92 220 C66 206 50 184 50 157 Z';

const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');

// スマホの枠と画面の <svg>。画面の中は 森の奥 → キーウィ → 森の手前 → 点線 の順に重ねる。
// 画面の中は写真なので、ground（地の明暗）に関わらず同じ絵にする（ground は mountPopout の手前のキーウィの影に使う）。
// id は SVG 内の id（clipPath・mask）の接頭辞。1 ページに複数置くときは変える。
export function phoneSvg({ ground = 'light', id = 'phone' } = {}) {
  const kiwiPlace = `translate(${f(IN_X)} ${f(IN_Y)}) scale(${f(IN_K * 10000) / 10000}) translate(${-KIWI_BOX.x} ${-KIWI_BOX.y})`;
  const kiwi = kiwiSvg({ pose: 'stand', t: 0, ground: 'light', id: `${id}-kiwi` })
    .replace('<svg ', `<svg x="${f(IN_X)}" y="${f(IN_Y)}" width="${f(KIWI_BOX.w * IN_K)}" height="${f(KIWI_BOX.h * IN_K)}" `);
  const path = `d="${OUTLINE_D}" pathLength="1000" fill="none"`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PHONE_VB.w} ${PHONE_VB.h}" aria-hidden="true" focusable="false">`,
    `<rect width="${PHONE_VB.w}" height="${PHONE_VB.h}" rx="72" fill="var(--phone-frame)"/>`,
    `<clipPath id="${id}-screen"><rect width="${SCREEN.w}" height="${SCREEN.h}" rx="52"/></clipPath>`,
    `<g transform="translate(${FRAME} ${FRAME})" clip-path="url(#${id}-screen)">`,
    `<rect width="${SCREEN.w}" height="${SCREEN.h}" fill="var(--surface)"/>`,
    `<g data-part="forest-back">${inner(forestSvg({ width: SCREEN.w, height: SCREEN.h, layer: 'back' }))}</g>`,
    `<g data-part="phone-kiwi">${kiwi}</g>`,
    `<g data-part="forest-front">${inner(forestSvg({ width: SCREEN.w, height: SCREEN.h, layer: 'front' }))}</g>`,
    // 点線: 破線が流れ続ける 2 本（下に濃い線、上に白い線）を、描いた所まで見せるマスクで切る
    `<g data-part="outline" transform="${kiwiPlace}">`,
    `<mask id="${id}-trace" maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="320"><path data-part="outline-reveal" ${path} stroke="hsl(0 0% 100%)" stroke-width="30" stroke-dasharray="0 2000"/></mask>`,
    `<g mask="url(#${id}-trace)" stroke-dasharray="${DASH}" stroke-linecap="round">`,
    `<path data-part="outline-dash" ${path} stroke="hsl(200 100% 30%)" stroke-width="14"/>`,
    `<path data-part="outline-dash" ${path} stroke="hsl(0 0% 100%)" stroke-width="8"/>`,
    `</g></g>`,
    `</g>`,
    `<rect x="${PHONE_VB.w / 2 - 70}" y="${FRAME + 18}" width="140" height="28" rx="14" fill="var(--phone-frame)"/>`,
    `<rect x="${PHONE_VB.w / 2 - 50}" y="${FRAME + 30}" width="100" height="4" rx="2" fill="var(--surface)"/>`,
    `</svg>`,
  ].join('');
}

// ---- 画面で動かす ----

let mountCount = 0; // 1 ページに複数置いたときに SVG の id が重ならないように

const pct = (n) => `${f(n * 100)}%`;

// stage（.start-stage）にスマホと手前のキーウィを置き、演出を 1 回流す。
// 時刻は rAF のタイムスタンプの差を足し上げる。タブが裏になったら途中で止めず finish() で最後の場面にする。
// prefers-reduced-motion: reduce では mount した時点で最後の場面にし、rAF を予約しない。
// finish() は何度呼んでも同じ（home.js は写真を選んだとき、キーウィを走らせる前に呼ぶ）。
export function mountPopout(stage, { ground = 'light' } = {}) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const id = `popout-${++mountCount}`;
  stage.style.position = 'relative';
  stage.style.aspectRatio = '1';
  stage.innerHTML = `<div class="popout-phone" style="position:absolute;left:${pct(PHONE.x)};top:${pct(PHONE.y)};width:${pct(PHONE.w)};height:${pct(PHONE.h)}">${phoneSvg({ ground, id })}</div>`
    + `<span class="start-kiwi" id="start-kiwi" aria-hidden="true" style="position:absolute;left:${pct(LAND.x)};top:${pct(LAND.y)};width:${pct(LAND.w)};transform-origin:0 0;visibility:hidden"></span>`;
  const q = (name) => stage.querySelector(`[data-part="${name}"]`);
  const phoneKiwi = q('phone-kiwi');
  const outline = q('outline');
  const reveal = q('outline-reveal');
  const dashes = [...stage.querySelectorAll('[data-part="outline-dash"]')];
  const kiwiEl = stage.querySelector('#start-kiwi');
  const kiwi = mountKiwi(kiwiEl, { pose: 'stand', ground });

  let t = 0;
  let last = null;
  let rafId = null;
  let jumped = false;
  let finished = false;
  let destroyed = false;

  function placeKiwi(p) {
    const pos = popoutJumpPos(p);
    kiwiEl.style.left = pct(pos.x);
    kiwiEl.style.top = pct(pos.y);
    kiwiEl.style.transform = `scale(${f(pos.scale * 100) / 100})`;
  }

  function render() {
    const s = popoutState(t);
    if (s.kiwiInPhone) {
      reveal.setAttribute('stroke-dasharray', `${f(s.trace * 1000)} 2000`);
      const off = `${f(-t * 60)}`; // 破線を流す
      dashes.forEach((d) => d.setAttribute('stroke-dashoffset', off));
      return;
    }
    if (!jumped) {
      jumped = true;
      phoneKiwi.setAttribute('display', 'none');
      outline.setAttribute('display', 'none');
      kiwiEl.style.visibility = '';
      kiwi.setPose('hop');
    }
    placeKiwi(s.jump);
  }

  function frame(ts) {
    rafId = null;
    if (destroyed || finished) return;
    if (document.hidden) { finish(); return; }
    if (last !== null) t += (ts - last) / 1000;
    last = ts;
    if (t >= POPOUT_TIMES.done) { finish(); return; }
    render();
    rafId = requestAnimationFrame(frame);
  }

  // 最後の場面: 画面の中のキーウィと点線を消し、手前のキーウィを着地の位置で立たせる。大きさの transform は外す（CSS の is-running に任せる）
  function finish() {
    if (destroyed || finished) return;
    finished = true;
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    document.removeEventListener('visibilitychange', onVisibility);
    phoneKiwi.setAttribute('display', 'none');
    outline.setAttribute('display', 'none');
    placeKiwi(1);
    kiwiEl.style.transform = '';
    kiwiEl.style.visibility = '';
    if (jumped) kiwi.setPose('stand');
    if (!reduced) listenTouch();
  }

  // 着地してから触れるようにする。pointer-events は css/site.css（舞台は none のまま、この形だけ auto）。
  // click なので、キーウィの上から指をすべらせたときは反応せずスクロールする。
  // マウスは乗せただけでも反応する（押せることが見た目で分からないため）。乗せたままではくり返さない
  function listenTouch() {
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hit.setAttribute('data-part', 'hit');
    hit.setAttribute('d', HIT_D);
    hit.setAttribute('fill', 'transparent');
    hit.addEventListener('click', () => kiwi.tickle());
    hit.addEventListener('pointerenter', (evt) => {
      if (evt.pointerType === 'mouse' && kiwi.pose === 'stand') kiwi.tickle();
    });
    kiwiEl.querySelector('svg').append(hit);
  }

  const onVisibility = () => { if (document.hidden) finish(); };

  if (reduced) {
    finish();
  } else {
    document.addEventListener('visibilitychange', onVisibility);
    rafId = requestAnimationFrame(frame);
  }

  return {
    kiwiEl,
    kiwi,
    finish,
    destroy() {
      if (destroyed) return;
      finish();
      destroyed = true;
      kiwi.destroy();
      stage.innerHTML = '';
    },
  };
}
