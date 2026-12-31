// 検査用のサーバー: frontend/ をそのまま配信し、切り抜きの API は偽物の応答を返す。
// 本物のバックエンド（Rust・SAM2 のモデル）なしで、作業画面まで進めて撮るためのもの。
//
//   node stub-server.mjs [port]
//   FRONTEND_DIR=<別の frontend/> で、別のブランチの frontend を配信できる（baseline.mjs が使う）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.env.FRONTEND_DIR || path.join(here, '..', '..', 'frontend'));
const port = Number(process.argv[2] || process.env.PORT || 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.wasm': 'application/wasm',
  '.riv': 'application/octet-stream',
};

// 写真: アップロード直後は元の写真、1 回でもタップしたら切り抜き済みの絵を返す（どちらも frontend/assets の例の絵）
const ORIGINAL = 'assets/kiwi-example-before.png';
const CUTOUT = 'assets/kiwi-example-after.webp';
let imageSeq = 0;
const segmented = new Set(); // 切り抜き済みの絵を返す image_id

// 白い背景で保存したときに返す JPEG（8x8 の白一色）。中身ではなく、形式と拡張子の受け渡しを確かめるためのもの
const WHITE_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AQH//2Q==', 'base64');

// 動画: 点を打ったら真ん中の楕円を残すマスクを返す（大きさは登録されたフレームに合わせる）
const frameSize = new Map(); // job_id -> { w, h }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendFile(res, rel) {
  const file = path.join(root, rel);
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

// multipart の中の PNG の大きさ（IHDR）を読む。JPEG なら null
function pngSize(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const at = buf.indexOf(sig);
  if (at < 0) return null;
  return { w: buf.readUInt32BE(at + 16), h: buf.readUInt32BE(at + 20) };
}

function ellipseMask(w, h) {
  const png = new PNG({ width: w, height: h, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
  const data = Buffer.alloc(w * h);
  const cx = w / 2, cy = h / 2, rx = w * 0.22, ry = h * 0.34;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      data[y * w + x] = d <= 1 ? 255 : 0;
    }
  }
  png.data = data;
  return PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false });
}

async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (m === 'POST' && (p === '/track-visit' || p === '/track-experiment')) {
    await readBody(req);
    res.writeHead(204).end();
    return true;
  }

  // ---- 写真 ----
  if (m === 'POST' && p === '/upload') {
    await readBody(req);
    imageSeq += 1;
    return json(res, 200, { session_id: `s${imageSeq}`, image_id: `i${imageSeq}` }), true;
  }
  if (m === 'POST' && p === '/upload-original') {
    await readBody(req);
    res.writeHead(204).end();
    return true;
  }
  if (m === 'POST' && (p === '/segment' || p === '/undo' || p === '/redo')) {
    await readBody(req);
    imageSeq += 1;
    const id = `i${imageSeq}`;
    if (p !== '/undo') segmented.add(id);
    return json(res, 200, { image_id: id }), true;
  }
  if (m === 'POST' && p === '/get-preview') {
    const { image_id } = JSON.parse((await readBody(req)).toString() || '{}');
    sendFile(res, segmented.has(image_id) ? CUTOUT : ORIGINAL);
    return true;
  }
  if (m === 'POST' && p === '/save') {
    const { background } = JSON.parse((await readBody(req)).toString() || '{}');
    return json(res, 200, { image_id: background === 'white' ? 'saved-white' : 'saved' }), true;
  }
  if (m === 'POST' && p === '/get-completed') {
    const { image_id } = JSON.parse((await readBody(req)).toString() || '{}');
    if (image_id === 'saved-white') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(WHITE_JPEG);
      return true;
    }
    sendFile(res, CUTOUT);
    return true;
  }

  // ---- 動画 ----
  if (m === 'POST' && p === '/video-jobs') {
    await readBody(req);
    const id = `job${++imageSeq}`;
    return json(res, 201, { job_id: id, upload_url: `/__stub-upload/${id}`, remaining_today: 3 }), true;
  }
  if (m === 'PUT' && p.startsWith('/__stub-upload/')) {
    await readBody(req);
    res.writeHead(200).end();
    return true;
  }
  let mm;
  if ((mm = p.match(/^\/video-jobs\/([^/]+)\/preview-frame$/)) && m === 'POST') {
    const body = await readBody(req);
    frameSize.set(mm[1], pngSize(body) || { w: 640, h: 360 });
    res.writeHead(204).end();
    return true;
  }
  if ((mm = p.match(/^\/video-jobs\/([^/]+)\/preview$/)) && m === 'POST') {
    await readBody(req);
    const { w, h } = frameSize.get(mm[1]) || { w: 640, h: 360 };
    res.writeHead(200, { 'Content-Type': 'image/png', 'X-Object-Present': 'true' });
    res.end(ellipseMask(w, h));
    return true;
  }
  if ((mm = p.match(/^\/video-jobs\/([^/]+)\/start$/)) && m === 'POST') {
    await readBody(req);
    return json(res, 202, { phase: 'queued', failure_code: null, remaining_today: 2 }), true;
  }
  if ((mm = p.match(/^\/video-jobs\/([^/]+)$/)) && m === 'GET') {
    // 進み具合の表示を撮るため、ずっと「切り抜き中 40%」のまま
    return json(res, 200, {
      phase: 'tracking', progress: 0.4, failure_code: null, quota_refunded: false, download_url: null, remaining_today: 2,
    }), true;
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (await api(req, res, url)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 404, { code: 'STUB_NOT_FOUND' });
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    const stat = fs.statSync(file);
    // 動画のシーク用に Range に答える
    const range = req.headers.range && req.headers.range.match(/bytes=(\d*)-(\d*)/);
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Number(range[2]) : stat.size - 1;
      res.writeHead(206, {
        'Content-Type': type, 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1,
      });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`stub server: http://127.0.0.1:${port}/ (frontend: ${root})`);
});
