// キーウィの例の書き出し。リポジトリ直下で `node scripts/kiwi/render.mjs <mode>` と動かす。
//   photo   … 写真の例「切り抜く前」1200×900 の PNG → frontend/assets/kiwi-example-before.png
//   video   … 動画の例「切り抜く前」1280×720・30fps・5 秒の MP4 → frontend/assets/kiwi-example-before.mp4（ffmpeg が要る）
//   favicon … キーウィの頭だけのアイコン一式（favicon.ico・assets/favicon-{48,192}.png・apple-touch-icon.png・video-favicon.png）
// 自分で静的サーバー（リポジトリ直下を配信）を立て、Playwright の chromium のページで
// frontend/js/kiwi.js と scripts/kiwi/forest.js を import して SVG を作り、PNG に描く。
// 乱数は種を固定したもの（forest.js）だけなので、同じコマンドはバイト単位で同じ PNG を書き出す。
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// playwright は NODE_PATH（全体に入れたもの）から探す。ES モジュールの import は NODE_PATH を見ないので require で読む
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.css': 'text/css' };

// リポジトリ直下を配信する小さな静的サーバー。/js/... は frontend/js/... に当てる（kiwi.js をアプリと同じ URL で読む）
function startServer() {
  const server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/__render.html';
    if (p === '/__render.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style><body></body>');
      return;
    }
    if (p.startsWith('/js/')) p = `/frontend${p}`;
    const file = path.join(ROOT, path.normalize(p));
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 共通: サーバーを立ててページを開き、fn(page, origin) を動かし、最後に必ず閉じる
async function withPage(fn) {
  const server = await startServer();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(`${origin}/`);
    return await fn(page, origin);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

// 共通: SVG の文字列を width×height の PNG にして out に書く
async function svgToPng(page, svg, width, height, out, { transparent = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.evaluate(([s, t]) => {
    document.documentElement.style.background = t ? 'transparent' : '#fff';
    document.body.style.background = t ? 'transparent' : '#fff';
    document.body.innerHTML = s;
  }, [svg, transparent]);
  const el = await page.$('body > svg');
  await el.screenshot({ path: out, omitBackground: transparent, animations: 'disabled' });
}

// ページの中で、kiwi.js と forest.js を import して 1 枚の SVG を作る（mode ごとに組み立て方を変える）
async function buildSvg(page, mode, opts) {
  return page.evaluate(async ({ mode, opts }) => {
    const { kiwiSvg } = await import('/js/kiwi.js');
    const { forestSvg } = await import('/scripts/kiwi/forest.js');
    const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    if (mode === 'photo') {
      const { width: W, height: H } = opts;
      // キーウィ: 表示範囲（340×270）を k 倍。足の裏（表示範囲の y=250）を森の足元の線 H×0.89 に合わせる。
      // 体の見えている部分（x 52〜325）の中心が横 46% に来るようにする（中央やや左）
      const k = (H / 900) * 2;
      const x0 = W * 0.46 - (188.5 - 20) * k;
      const y0 = H * 0.89 - (250 - 20) * k;
      const kiwi = kiwiSvg({ pose: 'stand', t: 0, facing: 1, ground: 'light' })
        .replace('<svg ', `<svg x="${x0}" y="${y0}" width="${340 * k}" height="${270 * k}" `);
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
        + inner(forestSvg({ width: W, height: H, layer: 'back' }))
        + kiwi
        + inner(forestSvg({ width: W, height: H, layer: 'front' }))
        + '</svg>';
    }
    throw new Error(`unknown mode: ${mode}`);
  }, { mode, opts });
}

async function renderPhoto() {
  const W = 1200, H = 900;
  const out = path.join(ROOT, 'frontend/assets/kiwi-example-before.png');
  await withPage(async (page) => {
    const svg = await buildSvg(page, 'photo', { width: W, height: H });
    await svgToPng(page, svg, W, H, out);
  });
  console.log(`wrote ${path.relative(ROOT, out)} (${W}x${H})`);
}

// ---- ファビコン ----
// 頭だけの SVG。数値は frontend/js/kiwi.js の立ち姿と同じ（頭の丸・白目・黒目・ハイライト・くちばし）。
// 切り出す正方形はくちばしの先（x≈326.6）まで入る範囲。継ぎ目（seam）は体との境目なので描かない
const HEAD_BOX = { x: 183, y: 33.4, size: 148 };
const HEAD_PARTS = [
  '<circle cx="227.2" cy="101.8" r="40" fill="hsl(194 100% 68%)"/>',
  '<path d="M256.1 119.8 L323.1 149.5 L262.4 108.5 Z" fill="hsl(32 100% 66%)" stroke="hsl(32 100% 66%)" stroke-width="7" stroke-linejoin="round"/>',
  '<circle cx="237.2" cy="97" r="12" fill="hsl(0 0% 100%)"/>',
  '<circle cx="240.4" cy="97.8" r="7.2" fill="hsl(0 0% 29%)"/>',
  '<circle cx="242.8" cy="94.6" r="2.5" fill="hsl(0 0% 100%)"/>',
].join('');
// 動画用の再生マーク（角の丸い三角）。頭の右下に置く
const PLAY_MARK = '<path d="M286 153 L286 179 L308 166 Z" fill="hsl(32 100% 50%)" stroke="hsl(32 100% 50%)" stroke-width="8" stroke-linejoin="round"/>';

// size×size の SVG。bg を渡すと明るい角丸の四角を敷き、頭はその中に pad（割合）の余白を空けて置く
function headIconSvg(size, { play = false, bg = null, pad = 0 } = {}) {
  const b = HEAD_BOX;
  const k = size * (1 - 2 * pad) / b.size;
  const ox = size * pad - b.x * k, oy = size * pad - b.y * k;
  const back = bg ? `<rect width="${size}" height="${size}" rx="${size * 0.22}" fill="${bg}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${back}<g transform="translate(${ox} ${oy}) scale(${k})">${HEAD_PARTS}${play ? PLAY_MARK : ''}</g></svg>`;
}

async function renderFavicon() {
  const assets = path.join(ROOT, 'frontend/assets');
  const jobs = [
    [headIconSvg(16), 16, 'favicon-16.png'],
    [headIconSvg(32), 32, 'favicon-32.png'],
    [headIconSvg(48), 48, 'favicon-48.png', assets],
    [headIconSvg(192), 192, 'favicon-192.png', assets],
    [headIconSvg(180, { bg: 'hsl(214 100% 95%)', pad: 0.1 }), 180, 'apple-touch-icon.png', assets],
    [headIconSvg(32, { play: true }), 32, 'video-favicon.png', path.join(ROOT, 'frontend')],
  ];
  const tmp = await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'kiwi-favicon-'));
  await withPage(async (page) => {
    for (const [svg, size, name, dir] of jobs) {
      const out = path.join(dir ?? tmp, name);
      await svgToPng(page, svg, size, size, out, { transparent: true });
    }
  });
  const { execFileSync } = await import('node:child_process');
  execFileSync('convert', ['16', '32', '48'].map((n) => n === '48' ? path.join(assets, 'favicon-48.png') : path.join(tmp, `favicon-${n}.png`)).concat(path.join(ROOT, 'frontend/favicon.ico')));
  await fs.rm(tmp, { recursive: true });
  console.log('wrote favicon.ico, favicon-48/192.png, apple-touch-icon.png, video-favicon.png');
}

// ---- 動画 ----
// 1 コマ目は体の中心が画面の左端（体の前半分・頭・くちばしが見える）、最後のコマはしっぽまで右端の外。等速で走り抜ける
const VIDEO = { W: 1280, H: 720, fps: 30, frames: 150 };

async function renderVideo() {
  const { W, H, fps, frames } = VIDEO;
  const out = path.join(ROOT, 'frontend/assets/kiwi-example-before.mp4');
  const tmp = await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'kiwi-video-'));
  try {
    await withPage(async (page) => {
      // 森（奥・手前）は 1 回だけ作ってページに置き、キーウィの <g> だけ毎コマ入れ替える
      await page.setViewportSize({ width: W, height: H });
      await page.evaluate(async ({ W, H }) => {
        const { forestSvg } = await import('/scripts/kiwi/forest.js');
        const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
        document.body.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
          + `<g>${inner(forestSvg({ width: W, height: H, layer: 'back' }))}</g><g id="kiwi-layer"></g>`
          + `<g>${inner(forestSvg({ width: W, height: H, layer: 'front' }))}</g></svg>`;
      }, { W, H });
      const el = await page.$('body > svg');
      for (let i = 0; i < frames; i++) {
        await page.evaluate(async ({ i, W, H, fps, frames }) => {
          const { kiwiSvg } = await import('/js/kiwi.js');
          // 写真の例と同じ大きさ（表示範囲 340×270 を k 倍）。足の裏を森の足元の線 H×0.89 に合わせる
          const k = (H / 900) * 2;
          // 体の中心（キーウィの x=150）の画面上の位置: 0 → 1440（しっぽ x=52 が右端を越える所）を等速で
          const cx = (1440 * i) / (frames - 1);
          const x0 = cx - (150 - 20) * k;
          const y0 = H * 0.89 - (250 - 20) * k;
          document.getElementById('kiwi-layer').innerHTML = kiwiSvg({ pose: 'run', t: i / fps, facing: 1, ground: 'light' })
            .replace('<svg ', `<svg x="${x0}" y="${y0}" width="${340 * k}" height="${270 * k}" `);
        }, { i, W, H, fps, frames });
        await el.screenshot({ path: path.join(tmp, `${String(i + 1).padStart(4, '0')}.png`), animations: 'disabled' });
      }
    });
    const { execFileSync } = await import('node:child_process');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmp, '%04d.png'),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-threads', '1', '-movflags', '+faststart', out], { stdio: 'inherit' });
    if (process.env.KIWI_FRAME_HASHES) {
      const { createHash } = await import('node:crypto');
      const lines = [];
      for (const n of (await fs.readdir(tmp)).sort()) lines.push(`${createHash('sha256').update(await fs.readFile(path.join(tmp, n))).digest('hex')}  ${n}`);
      await fs.writeFile(process.env.KIWI_FRAME_HASHES, lines.join('\n') + '\n');
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  console.log(`wrote ${path.relative(ROOT, out)} (${W}x${H}, ${fps}fps, ${frames} frames)`);
}

const MODES = { photo: renderPhoto, video: renderVideo, favicon: renderFavicon };
const mode = process.argv[2];
if (!MODES[mode]) {
  console.error(`使い方: node scripts/kiwi/render.mjs <${Object.keys(MODES).join('|')}>`);
  process.exit(2);
}
await MODES[mode]();
