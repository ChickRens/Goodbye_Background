// キーウィの例の書き出し。リポジトリ直下で `node scripts/kiwi/render.mjs <mode>` と動かす。
//   photo … 写真の例「切り抜く前」1200×900 の PNG → frontend/assets/kiwi-example-before.png
// 自分で静的サーバー（リポジトリ直下を配信）を立て、Playwright の chromium のページで
// frontend/js/kiwi.js と scripts/kiwi/forest.js を import して SVG を作り、PNG に描く。
// 乱数は使わないので、同じコマンドはバイト単位で同じ PNG を書き出す。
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
async function svgToPng(page, svg, width, height, out) {
  await page.setViewportSize({ width, height });
  await page.evaluate((s) => { document.body.innerHTML = s; }, svg);
  const el = await page.$('body > svg');
  await el.screenshot({ path: out, omitBackground: false, animations: 'disabled' });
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

const MODES = { photo: renderPhoto };
const mode = process.argv[2];
if (!MODES[mode]) {
  console.error(`使い方: node scripts/kiwi/render.mjs <${Object.keys(MODES).join('|')}>`);
  process.exit(2);
}
await MODES[mode]();
