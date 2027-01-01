// キーウィのマスコット: 絵（SVG）と走りの計算（時刻 → 部品の位置）。
// 絵と計算は純粋関数（kiwiPose / kiwiSvg）。画面で動かす mountKiwi だけが DOM を触る。
// 色は tokens.css に入れない（ダークモードでも同じ色）。影だけは地の色に合わせて ground で切り替える。

// 走りの値。もとはオーナーが走り方ラボで決めたもの（cycle 0.42・bounce 7・squash 1・lean 11・rock 1・headBob 4・tailWag 7）。
// 2026-12-17 のオーナーの「少しチープ」で、つぶれ・弾み・尾の振りを大きくし、少し速くした
export const KIWI_RUN = Object.freeze({
  cycle: 0.36, bounce: 11, squash: 9, lean: 14, rock: 3, headBob: 6, headLag: 25, tailWag: 16,
  stride: 60, lift: 28, toe: 22, dust: true, shadowOn: true, blink: true,
});

// その場で描くときの表示範囲（立ち姿・走りとも同じ。足元の影と土ぼこりまで入る）
export const KIWI_VIEWBOX = '20 20 340 270';

const C = {
  body: 'hsl(194 100% 68%)', streak: 'hsl(194 100% 78%)', seam: 'hsl(200 100% 61%)', orange: 'hsl(32 100% 66%)',
  white: 'hsl(0 0% 100%)', pupil: 'hsl(0 0% 29%)', dust: 'hsl(40 100% 88%)',
  shadowLight: 'hsl(214 100% 88%)', shadowDark: 'hsl(222 100% 12%)',
};
const BODY = { cx: 150, cy: 150, r: 77 };
const HEAD = { cx: 227.2, cy: 101.8, r: 40 };
const GROUND = 250; // 足の裏の高さ
const PIVOT = [150, 227]; // つぶれ・前のめりの中心（体の下端）
const HIPS = [122, 166]; // 足の付け根の x（奥の足・手前の足）
const STAND_FEET = [{ x: 108.4, y: 240.6, rot: 0 }, { x: 164.4, y: 250.9, rot: 0 }];
const DUST_LIFE = 0.42; // 土ぼこりが消えるまでの秒数
const BLINK_PERIOD = 2.6;
const BLINK_LEN = 0.14;

const clamp01 = (x) => Math.min(1, Math.max(0, x));

// 小数 1 桁に丸める（SVG の文字列を短く、毎回同じにする）
const f = (n) => Math.round(n * 10) / 10;

function blinkAt(t, run) {
  if (!run.blink) return 0;
  const s = t % BLINK_PERIOD;
  return s < BLINK_LEN ? Math.sin((s / BLINK_LEN) * Math.PI) : 0;
}

// 時刻 t 秒 → 各部品の位置。式は走り方ラボと同じ（値は KIWI_RUN で調整する）
export function kiwiPose(t, run = KIWI_RUN) {
  const u = (t / run.cycle) * 2 * Math.PI; // 奥の足の位相。手前の足は +π
  const up = Math.sin(u) ** 2; // 0 = 着地、1 = いちばん高い
  const contact = Math.cos(u) ** 2; // 1 = 着地の瞬間
  const lagU = u - (run.headLag / 100) * 1.6;
  const sq = (run.squash / 100) * contact ** 6; // 着地でつぶれる
  const st = (run.squash / 100) * 0.5 * up ** 2; // 跳んだときに少し伸びる
  const feet = [0, 1].map((k) => {
    const v = u + k * Math.PI;
    const air = Math.max(0, Math.sin(v));
    return {
      x: HIPS[k] - (Math.cos(v) * run.stride) / 2, // 空中で前へ、接地中は後ろへ
      y: GROUND - air * run.lift,
      rot: -run.toe * Math.sin(2 * v) * (air > 0 ? 1 : 0.15),
    };
  });
  return {
    bodyY: -run.bounce * up,
    sx: 1 + sq * 0.9 - st * 0.5,
    sy: 1 - sq + st,
    lean: run.lean + run.rock * Math.sin(u), // 2 歩で 1 往復
    headY: run.headBob * Math.sin(2 * lagU),
    headRot: (run.headBob / 3) * Math.sin(2 * lagU + 0.6),
    tail: run.tailWag * Math.sin(2 * u - 1.8),
    feet,
    up,
    blink: blinkAt(t, run),
  };
}

// 喜びジャンプ全体の長さ（2 回跳ねる。1 回 0.5 秒）。跳ね終わると mountKiwi が自分で立ち姿に戻す
export const KIWI_HOP_SECONDS = 1.0;
// 立ってから最初のしぐさまでの秒数（これより前は動きの無い立ち姿）
export const KIWI_IDLE_FIRST = 4;

const HOP_HEIGHTS = [52, 34]; // 1 回目・2 回目の高さ（2 回目は低くして弾みが収まって見えるようにする）
const SAD_SECONDS = 0.55; // しょんぼりに移る長さ。その後は形を変えない（呼吸だけ続ける）
const BREATH_PERIOD = 2.4; // 立ち姿の呼吸の周期
const BOB_SECONDS = 0.7; // 立ち姿のしぐさ「その場で小さく 2 回弾む」
const TILT_SECONDS = 0.9; // 首かしげ
const PECK_SECONDS = 0.6; // つつき（2 回）

// 決まった擬似乱数 0〜1（同じ k なら同じ値。しぐさの間隔・種類を時刻だけで決めるため）
const hash01 = (k) => {
  const x = Math.sin(k * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

// 動きの無い立ち姿（足は立ち姿の点。まばたきだけ時刻で動く）
function restPose(t) {
  return {
    bodyY: 0, sx: 1, sy: 1, lean: 0, headY: 0, headRot: 0, tail: 0,
    feet: STAND_FEET, up: 0, blink: blinkAt(t, KIWI_RUN),
  };
}

// 呼吸: 体がわずかに大きくなって縮み、頭と尻尾が少し遅れてついてくる。t=0 は呼吸の真ん中（restPose と同じ形）なので、
// t=0 で書き出す例の画像・ファビコンは変わらない
function breathe(P, t) {
  const b = Math.sin((2 * Math.PI * t) / BREATH_PERIOD);
  P.sy *= 1 + 0.022 * b;
  P.sx *= 1 - 0.01 * b;
  const lagIn = Math.min(1, t / 0.6); // 頭と尻尾の遅れは t=0 で 0 から始める（t=0 の形を変えない）
  P.headY += -1.6 * lagIn * Math.sin((2 * Math.PI * t) / BREATH_PERIOD - 0.5);
  P.tail += 3 * lagIn * Math.sin((2 * Math.PI * t) / BREATH_PERIOD - 1);
  return P;
}

// 0〜1 の進み → 少し行き過ぎてから戻る（back ease-out）
const easeOutBack = (x) => { const c = 1.9; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; };

// 立ち姿: KIWI_IDLE_FIRST 秒までは動かない。以後 4〜7 秒おきに首かしげかつつきをする。
// しぐさの始まり s_0 = 4、s_{k+1} = s_k + 4 + 3 × hash01(k)。種類は hash01(k + 100) < 0.5 なら首かしげ
export function kiwiStandPose(t) {
  const P = breathe(restPose(t), t);
  if (t < KIWI_IDLE_FIRST) return P;
  let s = KIWI_IDLE_FIRST;
  let k = 0;
  for (;;) {
    const next = s + 4 + 3 * hash01(k);
    if (next > t) break;
    s = next;
    k++;
  }
  const kind = hash01(k + 100);
  const tilt = kind < 0.4;
  const bob = kind >= 0.75;
  const dur = tilt ? TILT_SECONDS : bob ? BOB_SECONDS : PECK_SECONDS;
  const p = (t - s) / dur;
  if (p >= 1) return P;
  if (bob) {
    // その場で小さく 2 回弾む（つぶれてから伸びて跳ぶ。尻尾が遅れて振れる）
    const q = (p * 2) % 1;
    const h = Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (q - 0.2) / 0.8))));
    const crouch = q < 0.2 ? Math.sin((Math.PI * q) / 0.2) : 0;
    P.bodyY = -12 * h + 0;
    P.sy *= 1 - 0.09 * crouch + 0.05 * h;
    P.sx *= 1 + 0.07 * crouch - 0.03 * h;
    P.tail += 14 * Math.sin(2 * Math.PI * q - 1);
    P.headY += 3 * h;
    P.feet = STAND_FEET.map((ft) => ({ x: ft.x, y: ft.y + P.bodyY, rot: 0 }));
    P.up = h;
  } else if (tilt) {
    // くちばしを上へ向けて、少し行き過ぎてから戻る（headRot が負 = 上）
    P.headRot = -16 * Math.sin(Math.PI * p) * (1 + 0.25 * Math.sin(3 * Math.PI * p)) + 0;
    P.lean = -3 * Math.sin(Math.PI * p) + 0;
  } else {
    // 2 回つつく。2 回の間も戻りきらない（w が 0 にならない）ようにして、1 つのしぐさを 1 つと数えられるようにする
    const w = (0.65 - 0.35 * Math.cos(4 * Math.PI * p)) * Math.sqrt(Math.sin(Math.PI * p));
    P.lean = 22 * w + 0;
    P.headRot = 30 * w + 0;
  }
  return P;
}

// 喜びジャンプ: 0.5 秒ごとに 1 回 × 2 回（1 回目が高く、2 回目は低い）。1 回の中は
//   ため（0〜0.1: 低くなってつぶれ、尻尾が下がる）→ 跳ぶ（伸びて、上りは体が後ろへ反り、下りは前のめり。
//   足は体に引き寄せ、尻尾は跳ね上がり、頭は遅れてついてくる。いちばん高い所でうれしそうに目を細める）→
//   着地（つぶれてから少し行き過ぎて戻る）。KIWI_HOP_SECONDS 以後は立ち姿
export function kiwiHopPose(t) {
  if (t >= KIWI_HOP_SECONDS) return kiwiStandPose(t - KIWI_HOP_SECONDS);
  const half = KIWI_HOP_SECONDS / 2;
  const n = Math.min(1, Math.floor(t / half));
  const q = (t - n * half) / half; // 1 回の中の進み 0〜1
  const HOLD = 0.1; // ため（地面にいる）の割合
  const LAND = 0.84; // ここで着地し、残りはつぶれて戻る
  const air = Math.min(1, Math.max(0, (q - HOLD) / (LAND - HOLD))); // 空中の進み 0〜1
  const inAir = q > HOLD && q < LAND;
  const h = inAir ? Math.sin(Math.PI * air) : 0; // 0 = 地面、1 = いちばん高い
  const bodyY = Math.round(-HOP_HEIGHTS[n] * h * 1e6) / 1e6 + 0;
  const crouch = q <= HOLD ? Math.sin((Math.PI / 2) * (q / HOLD)) : inAir ? Math.max(0, 1 - air / 0.12) : 0; // ため → 跳んですぐ戻る
  // 着地: つぶれてから少し伸びすぎて戻る
  const lq = q >= LAND ? (q - LAND) / (1 - LAND) : 0;
  const land = q >= LAND ? Math.sin(1.5 * Math.PI * lq) * (1 - lq) : 0; // 後半は少し負（伸びすぎ）
  const env = inAir ? Math.min(1, air / 0.15, (1 - air) / 0.15) : 0; // 跳び立ちと着地で反り・頭の遅れをなめらかにつなぐ
  const stretch = inAir ? Math.sin(Math.PI * Math.min(1, air * 2)) * (1 - air) : 0; // 跳び立ちで伸びる
  const sq = 0.16 * crouch + 0.13 * land;
  const st = 0.14 * stretch;
  const tuck = 14 * h; // 足を体に引き寄せる
  const happy = h > 0.8 ? 1 : 0; // いちばん高い所で目を細める
  return {
    bodyY, sx: 1 + sq * 0.9 - st * 0.5, sy: 1 - sq + st,
    lean: (inAir ? -10 * Math.cos(Math.PI * air) * env + 4 * crouch : 4 * crouch + 6 * land) + 0,
    headY: (inAir ? 6 * Math.sin(Math.PI * air - 0.6) * env + 3 * crouch : 3 * crouch + 5 * land) + 0,
    headRot: (inAir ? -8 * h + 6 * crouch : 8 * land + 6 * crouch) + 0,
    tail: (inAir ? 26 * Math.sin(Math.PI * air) - 12 * crouch : -12 * crouch - 10 * land) + 0,
    feet: STAND_FEET.map((ft) => ({ x: ft.x + 4 * h, y: ft.y + bodyY - tuck, rot: -18 * h + 0 })),
    up: h, blink: happy || blinkAt(t, KIWI_RUN),
  };
}

// くすぐったがり（ホームのキーウィを触ったとき）: きゅっと縮む（0〜0.1 秒）→ 目を「＞」にして体をぷるぷる振り、
// 足をばたばたさせる（〜1 秒。だんだん収まる）→ 少し伸びすぎてから戻る。体は地面のあたりから離れない。
// KIWI_TICKLE_SECONDS 以後は立ち姿
export const KIWI_TICKLE_SECONDS = 1.25;
const TICKLE_PRESS = 0.1; // 縮みきる時刻
const TICKLE_END = 1.0; // ぷるぷるが止まる時刻
const TICKLE_BEATS = 5; // 左右に振る回数
export function kiwiTicklePose(t) {
  if (t >= KIWI_TICKLE_SECONDS) return kiwiStandPose(t - KIWI_TICKLE_SECONDS);
  const P = restPose(0);
  const press = t < TICKLE_PRESS ? Math.sin((Math.PI / 2) * (t / TICKLE_PRESS)) : Math.max(0, 1 - (t - TICKLE_PRESS) / 0.1);
  const q = clamp01((t - TICKLE_PRESS) / (TICKLE_END - TICKLE_PRESS)); // ぷるぷるの進み 0〜1
  const e = Math.min(1, q / 0.08) * (1 - q) ** 0.55; // 強さ
  const a = 2 * Math.PI * TICKLE_BEATS * q;
  const w = Math.sin(a) * e;
  const lq = clamp01((t - TICKLE_END) / (KIWI_TICKLE_SECONDS - TICKLE_END));
  const back = Math.sin(2 * Math.PI * lq) * (1 - lq); // 伸びすぎて戻る
  P.lean = 13 * w + 3 * press;
  P.headRot = -19 * Math.sin(a - 0.9) * e + 10 * press; // 頭と尻尾は体から少し遅れる
  P.headY = -4 * Math.abs(Math.sin(a - 0.5)) * e + 9 * press;
  P.tail = 30 * Math.sin(a * 2 - 0.6) * e - 14 * press;
  P.bodyY = -7 * Math.abs(w);
  P.sy = 1 - 0.17 * press + 0.05 * Math.abs(w) + 0.05 * back;
  P.sx = 1 + 0.14 * press - 0.03 * Math.abs(w) - 0.03 * back;
  P.feet = STAND_FEET.map((ft, k) => {
    const up = Math.max(0, k ? w : -w); // 片足ずつ上げる
    return { x: ft.x + 3 * up, y: ft.y - 20 * up, rot: -16 * up };
  });
  P.up = 0.25 * Math.abs(w);
  P.blink = t > 0.04 && t < TICKLE_END - 0.02 ? 1 : 0;
  return P;
}

// しょんぼり: 0.55 秒で立ち姿から体がしぼみ、うつむき（少し行き過ぎて戻る）、尻尾が下がり、目が半分閉じる。
// その後は形はそのままで、遅い呼吸だけする（目は時刻でまばたきしない）
export function kiwiSadPose(t) {
  const x = Math.min(1, Math.max(0, t / SAD_SECONDS));
  const e = easeOutBack(x);
  const P = restPose(0);
  P.headRot = 25 * e;
  P.headY = 7 * e;
  P.tail = -22 * e;
  P.lean = 5 * e;
  P.sy = 1 - 0.06 * e;
  P.sx = 1 + 0.03 * e;
  P.blink = 0.6 * Math.min(1, x * 1.4);
  if (t > SAD_SECONDS) {
    const b = Math.sin((2 * Math.PI * (t - SAD_SECONDS)) / 3.2);
    P.sy *= 1 + 0.012 * b;
    P.headY += 1.2 * b;
  }
  return P;
}

// pose の名前 → 計算（土ぼこりは run だけ）
const POSES = { stand: kiwiStandPose, run: kiwiPose, hop: kiwiHopPose, sad: kiwiSadPose, tickle: kiwiTicklePose };
// 1 回だけの動きの長さ。終わると mountKiwi が自分で立ち姿に戻す
const ONCE = { hop: KIWI_HOP_SECONDS, tickle: KIWI_TICKLE_SECONDS };
const poseAt = (pose, t) => (POSES[pose] || kiwiStandPose)(t);

// 目。b は閉じ具合 0〜1。b > 0.85 は閉じた目（> の形の線）
function eyeSvg(b) {
  const ex = 237.2, ey = 97;
  if (b > 0.85) {
    return `<path d="M${ex - 8} ${ey - 7} L${ex + 5} ${ey} L${ex - 8} ${ey + 7}" stroke="${C.pupil}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  }
  const sy = 1 - b;
  return `<g transform="translate(0 ${f(ey * b)}) scale(1 ${f(sy * 100) / 100})"><circle cx="${ex}" cy="${ey}" r="12" fill="${C.white}"/><circle cx="${f(ex + 3.2)}" cy="${f(ey + 0.8)}" r="7.2" fill="${C.pupil}"/><circle cx="${f(ex + 5.6)}" cy="${f(ey - 2.4)}" r="2.5" fill="${C.white}"/></g>`;
}

// 着地の時刻（半周期ごと）から土ぼこりの粒を作る
function dustSvg(t, run) {
  if (!run.dust) return '';
  const half = run.cycle / 2;
  const last = Math.floor(t / half);
  let out = '';
  for (let k = last; k > last - 4; k--) {
    const age = t - k * half;
    if (age < 0 || age > DUST_LIFE) continue;
    const p = age / DUST_LIFE;
    const x = HIPS[k % 2 === 0 ? 1 : 0] - run.stride / 2 - 6;
    const a = 0.85 * (1 - p);
    for (const [dx, dy, r0] of [[0, 0, 5], [-10, -4, 4], [-4, -9, 3.5]]) {
      out += `<circle cx="${f(x + dx - p * 26)}" cy="${f(GROUND - 3 + dy - p * 8)}" r="${f(r0 + p * 7)}" fill="${C.dust}" opacity="${f(a * 100) / 100}"/>`;
    }
  }
  return out;
}

// 抜けた羽毛: 触るたびに背中から 5 枚ふわっと上がり、左右に揺れながら落ちて消える。[x, y, 横へ流れる幅, 出る時刻, 大きさ]
const FLUFF = [[96, 96, -46, 0.06, 1], [134, 74, -14, 0.1, 0.8], [160, 72, 30, 0.16, 1.05], [78, 122, -62, 0.24, 0.8], [176, 78, 62, 0.34, 0.85]];
const FLUFF_LIFE = 1.05;
export const KIWI_FLUFF_SECONDS = 0.34 + FLUFF_LIFE; // 触ってから最後の 1 枚が消えるまで
// t = 触ってからの秒数
function fluffSvg(t) {
  let out = '';
  for (const [x, y, drift, start, size] of FLUFF) {
    const p = (t - start) / FLUFF_LIFE;
    if (p < 0 || p > 1) continue;
    const sway = Math.sin(p * 8 + x);
    const rise = 92 * (1 - (1 - Math.min(1, p / 0.35)) ** 2);
    const px = x + drift * Math.sqrt(p) + 10 * sway;
    const py = y - rise + 74 * Math.max(0, p - 0.35) ** 1.2;
    const scale = size * Math.min(1, p / 0.12);
    out += `<path d="M-15 0 Q-4 -10 15 -1 Q-3 9 -15 0 Z" transform="translate(${f(px)} ${f(py)}) rotate(${f(-20 + 38 * sway)}) scale(${f(scale * 100) / 100})" fill="${C.streak}" opacity="${f((1 - p ** 4) * 100) / 100}"/>`;
  }
  return out;
}

// 2 つの姿の間（x: 0〜1）。まばたきは行き先のまま
function mixPose(A, B, x) {
  const m = (a, b) => a + (b - a) * x;
  const out = { blink: B.blink };
  for (const n of ['bodyY', 'sx', 'sy', 'lean', 'headY', 'headRot', 'tail', 'up']) out[n] = m(A[n], B[n]);
  out.feet = B.feet.map((ft, i) => ({ x: m(A.feet[i].x, ft.x), y: m(A.feet[i].y, ft.y), rot: m(A.feet[i].rot, ft.rot) }));
  return out;
}
const TICKLE_BLEND = 0.07; // 触られた瞬間の姿からつなぐ秒数

// 部品ごとの transform（kiwiSvg の初期描画と mountKiwi の毎フレーム更新で同じ式を使う）
const upperTransform = (P) => `translate(0 ${f(P.bodyY)}) rotate(${f(P.lean)} ${PIVOT[0]} ${PIVOT[1]}) translate(${PIVOT[0]} ${PIVOT[1]}) scale(${f(P.sx * 1000) / 1000} ${f(P.sy * 1000) / 1000}) translate(${-PIVOT[0]} ${-PIVOT[1]})`;
const headTransform = (P) => `translate(0 ${f(P.headY)}) rotate(${f(P.headRot)} ${HEAD.cx} ${f(HEAD.cy + HEAD.r)})`;
const tailTransform = (P) => `rotate(${f(P.tail)} 84 157)`;
const seamTransform = (P) => `translate(0 ${f(P.headY)})`;
const footTransform = (ft) => `translate(${f(ft.x)} ${f(ft.y)}) rotate(${f(ft.rot)})`;
const shadowRx = (P) => f(70 - 22 * P.up);

const shoe = (k, ft) =>
  `<g data-part="foot${k}" transform="${footTransform(ft)}"><rect x="-7.2" y="-14.4" width="14.4" height="14.4" rx="5.4" fill="${C.orange}"/><ellipse cx="9" cy="-4" rx="9" ry="4.5" fill="${C.orange}"/></g>`;

// その時刻の姿の <svg> 文字列。pose: 'stand' | 'run' | 'hop' | 'sad' | 'tickle'、facing: 1（右向き）| -1（左向き）、ground: 'light' | 'dark'（影の色）
// id は SVG 内の id（clipPath）の接頭辞。1 ページに複数匹置くときは匹ごとに変える（同じ id が重なると、
// 隠れた方を参照して切り抜きが外れることがある）。既定のままなら同じ時刻は同じ文字列になる。
// 部品の <g data-part="..."> の transform を毎フレーム書き換えて動かす（mountKiwi）。
export function kiwiSvg({ pose = 'stand', t = 0, facing = 1, ground = 'light', id = 'kiwi' } = {}) {
  const run = KIWI_RUN;
  const running = pose === 'run';
  const P = poseAt(pose, t);
  const upper = upperTransform(P);
  const head = headTransform(P);
  const shadowFill = ground === 'dark' ? C.shadowDark : C.shadowLight;
  const body = [
    `<ellipse data-part="shadow" cx="150" cy="253" rx="${shadowRx(P)}" ry="7" fill="${shadowFill}"${run.shadowOn ? '' : ' display="none"'}/>`,
    `<g data-part="dust">${running ? dustSvg(t, run) : pose === 'tickle' ? fluffSvg(t) : ''}</g>`,
    shoe(0, P.feet[0]),
    `<g data-part="upper" transform="${upper}">`,
    `<g data-part="tail" transform="${tailTransform(P)}" fill="${C.body}"><circle cx="65.2" cy="156.7" r="13.5"/><circle cx="71.9" cy="137.8" r="10.8"/><circle cx="71.9" cy="175.6" r="10.8"/></g>`,
    `<clipPath id="${id}-clip-body"><circle cx="${BODY.cx}" cy="${BODY.cy}" r="${BODY.r}"/></clipPath>`,
    `<circle cx="${BODY.cx}" cy="${BODY.cy}" r="${BODY.r}" fill="${C.body}"/>`,
    `<g clip-path="url(#${id}-clip-body)">`,
    `<g stroke="${C.streak}" stroke-width="7" stroke-linecap="round" fill="none"><path d="M96.8 133.1 q26.3 -13.7 52.5 0"/><path d="M94.5 158.5 q31.6 -13.7 63.3 0"/><path d="M96.8 183.9 q26.3 -13.7 52.5 0"/></g>`,
    `<g data-part="seam" transform="${seamTransform(P)}"><circle cx="${HEAD.cx}" cy="${HEAD.cy}" r="${HEAD.r}" fill="none" stroke="${C.seam}" stroke-width="6"/></g>`,
    `</g>`,
    `<g data-part="head" transform="${head}">`,
    `<circle cx="${HEAD.cx}" cy="${HEAD.cy}" r="${HEAD.r}" fill="${C.body}"/>`,
    `<path d="M256.1 119.8 L323.1 149.5 L262.4 108.5 Z" fill="${C.orange}" stroke="${C.orange}" stroke-width="7" stroke-linejoin="round"/>`,
    `<g data-part="eye">${eyeSvg(P.blink)}</g>`,
    `</g>`,
    `</g>`,
    shoe(1, P.feet[1]),
  ].join('');
  const inner = facing === -1 ? `<g transform="translate(380 0) scale(-1 1)">${body}</g>` : body;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${KIWI_VIEWBOX}" aria-hidden="true" focusable="false">${inner}</svg>`;
}
// ---- 画面で動かす ----

let mountCount = 0; // 匹ごとに clipPath の id を変えるための通し番号

// container にキーウィを置いて動かす。SVG は 1 回だけ入れ、毎フレームは部品の transform（と目・土ぼこり・影）だけ書き換える。
// 立ち姿でもまばたきのために rAF を 1 本回す。止める条件:
//   - prefers-reduced-motion: reduce … 何も予約しない（立ち姿・目を開けたまま。setPose も無視）
//   - タブが裏（document.hidden）／画面の外（IntersectionObserver が isIntersecting: false）… 予約しない。戻ると続きから
// 時刻は rAF のタイムスタンプの差を足し上げる（止まっていた間は進まない）。setPose の時点を t=0 にする。
// 'hop'（喜びジャンプ）・'tickle'（くすぐったがり）は終わると自分で 'stand' に戻る。'sad'（しょんぼり）は setPose で変えるまで続く。
export function mountKiwi(container, { pose = 'stand', facing = 1, ground = 'light' } = {}) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cur = reduced ? 'stand' : pose;
  let t = 0; // 動きの経過秒
  let last = null; // 直前のフレームのタイムスタンプ（止まっている間は null）
  let rafId = null;
  let visible = true; // まだ観測されていない間は見えている扱い
  let destroyed = false;
  let from = null; // 触られた瞬間の姿（tickle の初めの TICKLE_BLEND 秒だけ使う）
  let fluffs = []; // 舞っている羽毛。1 つ = 触ってからの秒数（続けて触ると重なる）

  container.classList.add('kiwi');
  container.innerHTML = kiwiSvg({ pose: cur, t: 0, facing, ground, id: `kiwi-${++mountCount}` });
  const svg = container.querySelector('svg');
  const part = (name) => svg.querySelector(`[data-part="${name}"]`);
  const el = Object.fromEntries(['upper', 'head', 'tail', 'foot0', 'foot1', 'seam', 'eye', 'dust', 'shadow'].map((n) => [n, part(n)]));
  let lastEye = el.eye.innerHTML;
  let lastDust = el.dust.innerHTML;

  function poseNow() {
    const P = poseAt(cur, t);
    return from && t < TICKLE_BLEND ? mixPose(from, P, t / TICKLE_BLEND) : P;
  }

  function render() {
    const P = poseNow();
    el.upper.setAttribute('transform', upperTransform(P));
    el.head.setAttribute('transform', headTransform(P));
    el.tail.setAttribute('transform', tailTransform(P));
    el.seam.setAttribute('transform', seamTransform(P));
    el.foot0.setAttribute('transform', footTransform(P.feet[0]));
    el.foot1.setAttribute('transform', footTransform(P.feet[1]));
    el.shadow.setAttribute('rx', shadowRx(P));
    const eye = eyeSvg(P.blink);
    if (eye !== lastEye) { el.eye.innerHTML = eye; lastEye = eye; }
    const dust = cur === 'run' ? dustSvg(t, KIWI_RUN) : fluffs.map(fluffSvg).join('');
    if (dust !== lastDust) { el.dust.innerHTML = dust; lastDust = dust; }
  }

  const canRun = () => !destroyed && !reduced && visible && !document.hidden;

  function frame(ts) {
    rafId = null;
    if (!canRun()) { last = null; return; }
    const dt = last !== null ? (ts - last) / 1000 : 0;
    t += dt;
    last = ts;
    if (fluffs.length) fluffs = fluffs.map((age) => age + dt).filter((age) => age < KIWI_FLUFF_SECONDS);
    // 1 回だけの動きが終わったら続けて立つ（t は立ってからの経過に引き直す）
    if (ONCE[cur] && t >= ONCE[cur]) { t -= ONCE[cur]; cur = 'stand'; }
    render();
    schedule();
  }

  function schedule() {
    if (rafId === null && canRun()) rafId = requestAnimationFrame(frame);
  }

  function pause() {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    last = null;
  }

  function sync() { if (canRun()) schedule(); else pause(); }

  const onVisibility = () => sync();
  document.addEventListener('visibilitychange', onVisibility);
  let observer = null;
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting;
      sync();
    });
    observer.observe(container);
  }
  schedule();

  return {
    setPose(next) {
      if (destroyed || reduced || next === cur) return;
      cur = next;
      t = 0;
      from = null;
      fluffs = [];
      last = null;
      render();
      schedule();
    },
    // 触られた: くすぐったがる。くすぐったがっている途中なら、今の姿からつないで頭からやり直す。
    // 走る・跳ねる・しょんぼりの間は何もしない
    tickle() {
      if (destroyed || reduced || (cur !== 'stand' && cur !== 'tickle')) return;
      from = poseNow();
      cur = 'tickle';
      t = 0;
      fluffs = [...fluffs, 0].slice(-4); // 連打しても羽毛は 4 回分まで
      render();
      schedule();
    },
    get pose() { return cur; },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pause();
      document.removeEventListener('visibilitychange', onVisibility);
      if (observer) observer.disconnect();
      container.innerHTML = '';
      container.classList.remove('kiwi');
    },
  };
}
