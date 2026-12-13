// キーウィの例（写真・動画）の背景にする森。キーウィと同じ平らな絵柄で描く。
// 形は丸・角の丸い四角・角の丸い三角だけ（三角は同じ色の太い線＋ stroke-linejoin="round" で角を丸める）。
// 色は S=100%・L=40〜90%。グラデーション・輪郭線は使わない。
// 乱数は種を固定した自前の乱数（Math.random は使わない）なので、同じ大きさなら毎回同じ文字列になる。
// トップの演出（js/popout.js。スマホに映る写真）と、例の画像を書き出す scripts/kiwi/render.mjs（ブラウザで import する）の両方が使う。

// 色（キーウィの空色 hsl(194 100% 68%) が浮くよう、緑は黄緑〜緑の L 40〜60、空は淡い黄緑にする）
const C = {
  sky: 'hsl(70 100% 90%)',
  farLeaf: 'hsl(95 100% 82%)', // いちばん奥の木（淡い）
  farTrunk: 'hsl(45 100% 84%)',
  backLeaf: 'hsl(105 100% 68%)', // 2 列目の木
  backTrunk: 'hsl(40 100% 76%)', // キーウィの後ろに来るので、くちばし・足のオレンジから離した淡い色
  hedge: 'hsl(115 100% 56%)', // 地面の奥の低い茂みの列
  midLeaf: 'hsl(128 100% 43%)', // 手前の木（濃い）
  midLeafDark: 'hsl(145 100% 40%)',
  trunk: 'hsl(25 100% 40%)', // 幹（S=100 の茶はオレンジ寄りになる）
  ground: 'hsl(85 100% 62%)',
  groundNear: 'hsl(95 100% 50%)',
  fern: 'hsl(150 100% 40%)',
  fernLight: 'hsl(135 100% 43%)',
  grass: 'hsl(125 100% 40%)',
  grassLight: 'hsl(100 100% 46%)',
  bush: 'hsl(140 100% 40%)',
  berry: 'hsl(198 100% 60%)', // 空色の小物（キーウィに近い色）
  cap: 'hsl(28 100% 58%)', // キノコのかさ（オレンジ。キーウィの足・くちばしに近い色）
  capDot: 'hsl(40 100% 88%)',
  stem: 'hsl(42 100% 86%)',
};

// 種を固定した乱数（mulberry32）。0 以上 1 未満を返す関数を作る
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 小数 1 桁に丸める（文字列を短く、毎回同じにする）
const f = (n) => Math.round(n * 10) / 10;

const circle = (cx, cy, r, fill) => `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${fill}"/>`;
const rrect = (x, y, w, h, rx, fill, extra = '') =>
  `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(rx)}" fill="${fill}"${extra}/>`;
// 角の丸い三角。round は角の丸み（線の太さ）
const tri = (pts, fill, round, extra = '') =>
  `<path d="M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(' L')} Z" fill="${fill}" stroke="${fill}" stroke-width="${f(round)}" stroke-linejoin="round"${extra}/>`;

// 丸い葉の木: 幹（角の丸い四角）＋丸の集まり。x は幹の中心、base は根元の y、h は全体の高さ
function roundTree(x, base, h, leaf, trunk, rand) {
  const tw = h * 0.09;
  const crownY = base - h * 0.62;
  const r = h * 0.24;
  // 幹の上端は下の葉の丸の中に隠す（丸と丸のすき間から幹の先が見えないように）
  const top = crownY + r * 0.35;
  let out = rrect(x - tw / 2, top, tw, base - top + tw / 2, tw / 2, trunk);
  const blobs = [[0, -0.5, 1], [-0.75, 0.15, 0.78], [0.75, 0.15, 0.78], [0, 0.4, 0.95]];
  for (const [dx, dy, k] of blobs) {
    const j = 1 + (rand() - 0.5) * 0.12;
    out += circle(x + dx * r, crownY + dy * r, r * k * j, leaf);
  }
  return out;
}

// とがり屋根の木（モミ）: 幹＋角の丸い三角を 3 段。
function pineTree(x, base, h, leaf, trunk) {
  const tw = h * 0.08;
  let out = rrect(x - tw / 2, base - h * 0.3, tw, h * 0.3 + tw / 2, tw / 2, trunk);
  const round = h * 0.06;
  for (let i = 0; i < 3; i++) {
    const top = base - h + i * h * 0.2 + round / 2;
    const bot = base - h * 0.5 + i * h * 0.14 - round / 2;
    const half = h * (0.2 + i * 0.07);
    out += tri([[x, top], [x - half, bot], [x + half, bot]], leaf, round);
  }
  return out;
}

// シダ: 斜めに伸びる軸（角の丸い四角）に、先へ行くほど短くなる葉（角の丸い四角）を左右に斜め上へ並べる。angle は度（0 = 真上）
function fern(x, base, len, angle, color) {
  const n = 8;
  const stem = len * 0.04;
  let out = rrect(-stem / 2, -len, stem, len, stem / 2, color);
  for (let i = 0; i < n; i++) {
    const y = -len * (0.12 + (0.82 * i) / n);
    const l = len * 0.3 * (1 - (i / n) * 0.75);
    const w = len * 0.075 * (1 - (i / n) * 0.4);
    for (const side of [-1, 1]) {
      out += `<g transform="translate(0 ${f(y)}) rotate(${side * 58})">${rrect(-w / 2, -l, w, l, w / 2, color)}</g>`;
    }
  }
  return `<g transform="translate(${f(x)} ${f(base)}) rotate(${f(angle)})">${out}</g>`;
}

// 草の株: 先の丸い細長い三角を扇に広げる
function grassTuft(x, base, h, color, rand) {
  let out = '';
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a = (i - (n - 1) / 2) * 13 + (rand() - 0.5) * 6;
    const hh = h * (i === 2 ? 1 : 0.65 + rand() * 0.25);
    const w = h * 0.07;
    const blade = tri([[0, -hh], [-w, 0], [w, 0]], color, w * 0.9);
    out += `<g transform="translate(${f(x)} ${f(base)}) rotate(${f(a)})">${blade}</g>`;
  }
  return out;
}

// しげみ（丸の集まり）と空色の実
function bushWithBerries(x, base, w, rand) {
  const r = w * 0.3;
  let out = '';
  for (const [dx, dy, k] of [[-0.55, -0.6, 0.8], [0.55, -0.6, 0.8], [0, -0.95, 1]]) out += circle(x + dx * w * 0.5, base + dy * r, r * k, C.bush);
  out += rrect(x - w * 0.55, base - r * 0.7, w * 1.1, r * 0.7, r * 0.35, C.bush);
  const berries = [[-0.3, -1.1], [-0.22, -1.25], [-0.38, -1.25], [0.28, -0.75], [0.36, -0.88], [0.2, -0.9]];
  for (const [dx, dy] of berries) out += circle(x + dx * w + (rand() - 0.5) * 2, base + dy * r, w * 0.06, C.berry);
  return out;
}

// キノコ: 角の丸い四角の柄＋半円に近いかさ（丸を地面の上で切らずに、かさの下に柄を重ねて形を作る）
function mushroom(x, base, h) {
  const sw = h * 0.32;
  const capR = h * 0.5;
  let out = rrect(x - sw / 2, base - h * 0.7, sw, h * 0.7, sw * 0.4, C.stem);
  // かさ: 横長の角の丸い四角（下半分の丸み）＋丸。平らな下面
  out += `<path d="M${f(x - capR)} ${f(base - h * 0.62)} A${f(capR)} ${f(capR * 0.9)} 0 0 1 ${f(x + capR)} ${f(base - h * 0.62)} Z" fill="${C.cap}" stroke="${C.cap}" stroke-width="${f(h * 0.08)}" stroke-linejoin="round"/>`;
  out += circle(x - capR * 0.35, base - h * 0.62 - capR * 0.45, h * 0.07, C.capDot);
  out += circle(x + capR * 0.3, base - h * 0.62 - capR * 0.6, h * 0.055, C.capDot);
  return out;
}

// 森の SVG。layer: 'back' = キーウィの後ろ（空・木・地面・シダ・小物）、'front' = 手前の草（キーウィの足元に少し重なる）。
// 絵は高さ基準で拡大縮小し、横は幅いっぱいに並べる（写真 1200×900 と動画 1280×720 の両方で使う）。
// キーウィは横の中央やや左・地面の線（height × 0.89）に立つ前提で、その周りには同じ色の物を置かない。
export function forestSvg({ width, height, layer }) {
  const W = width;
  const H = height;
  const s = H / 900; // 写真の例（高さ 900）を 1 とする
  const groundY = H * 0.78; // 奥の地面の上端
  const footY = H * 0.89; // キーウィの足の裏
  let out = '';
  if (layer === 'back') {
    const rand = rng(20261212);
    out += `<rect x="0" y="0" width="${W}" height="${H}" fill="${C.sky}"/>`;
    // いちばん奥: 淡い木を横いっぱいに（上まで届く高さにして、空はすき間に少し見えるだけにする）
    for (let x = -30 * s, i = 0; x < W + 100 * s; x += 105 * s, i++) {
      const h = (560 + rand() * 160) * s;
      out += i % 3 === 1 ? pineTree(x, groundY, h, C.farLeaf, C.farTrunk) : roundTree(x, groundY, h, C.farLeaf, C.farTrunk, rand);
    }
    // 2 列目: 少し濃い木
    for (let x = 50 * s, i = 0; x < W + 100 * s; x += 165 * s, i++) {
      const h = (430 + rand() * 120) * s;
      const xx = x + (rand() - 0.5) * 40 * s;
      out += i % 2 === 0 ? pineTree(xx, groundY + 8 * s, h, C.backLeaf, C.backTrunk) : roundTree(xx, groundY + 8 * s, h, C.backLeaf, C.backTrunk, rand);
    }
    // 地面の奥の低い茂みの列（幹が柵のように並んで見えるのを隠す）
    for (let x = -20 * s; x < W + 60 * s; x += 62 * s) {
      const r = (80 + rand() * 30) * s;
      out += circle(x, groundY + 8 * s - r * 0.55, r, C.hedge);
    }
    // 手前の木: 濃い緑。キーウィの後ろ（中央）は避けて左右の端に寄せる
    const mid = [[0.035, 640, 'r'], [0.175, 500, 'p'], [0.86, 470, 'p'], [0.975, 620, 'r']];
    for (const [px, h, kind] of mid) {
      const x = W * px;
      const leaf = kind === 'p' ? C.midLeafDark : C.midLeaf;
      out += kind === 'p' ? pineTree(x, groundY + 22 * s, h * s, leaf, C.trunk) : roundTree(x, groundY + 22 * s, h * s, leaf, C.trunk, rand);
    }
    // 地面: 奥と手前の 2 段（角の丸い四角を画面の外まで広げる）
    out += rrect(-100 * s, groundY, W + 200 * s, H - groundY + 100 * s, 60 * s, C.ground);
    out += rrect(-100 * s, H * 0.86, W + 200 * s, H * 0.14 + 100 * s, 60 * s, C.groundNear);
    // 奥の草
    for (let x = 20 * s; x < W; x += 90 * s) {
      out += grassTuft(x + (rand() - 0.5) * 30 * s, groundY + 18 * s, 34 * s, C.grassLight, rand);
    }
    // シダ: 左右に多め
    out += fern(W * 0.04, H * 0.92, 230 * s, -30, C.fern);
    out += fern(W * 0.09, H * 0.93, 260 * s, -8, C.fernLight);
    out += fern(W * 0.15, H * 0.92, 200 * s, 22, C.fern);
    out += fern(W * 0.83, H * 0.93, 210 * s, -24, C.fern);
    out += fern(W * 0.9, H * 0.93, 260 * s, 6, C.fernLight);
    out += fern(W * 0.97, H * 0.92, 220 * s, 30, C.fern);
    // 空色の実のしげみ（左奥。キーウィからは離す）と、オレンジのキノコ（右下と左奥。キーウィには触れない）
    out += bushWithBerries(W * 0.2, groundY + 40 * s, 110 * s, rand);
    out += mushroom(W * 0.77, H * 0.9, 46 * s);
    out += mushroom(W * 0.805, H * 0.905, 30 * s);
    out += mushroom(W * 0.13, groundY + 30 * s, 28 * s);
  } else {
    const rand = rng(1212);
    // 手前の草: 下のふちに沿って並べる。キーウィの足元（中央やや左）にも少しだけ重ねる
    for (let x = 10 * s; x < W; x += 70 * s) {
      out += grassTuft(x + (rand() - 0.5) * 24 * s, H + 6 * s, (44 + rand() * 20) * s, C.grass, rand);
    }
    out += grassTuft(W * 0.37, footY + 8 * s, 30 * s, C.grass, rand);
    out += grassTuft(W * 0.555, footY + 10 * s, 26 * s, C.grass, rand);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${out}</svg>`;
}
