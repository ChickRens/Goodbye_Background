// 撮る画面と画面幅の一覧。画面を足すときはここに 1 行足す。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '..', '..', 'frontend', 'assets');

// 幅は、いちばん狭いスマホ（320）、よくある iPhone（375・390）、タブレット横・小さいノート PC（1024）、大きい画面（1600）
export const VIEWPORTS = [
  { name: 'w320', width: 320, height: 568, mobile: true },
  { name: 'w375', width: 375, height: 667, mobile: true },
  { name: 'w390', width: 390, height: 844, mobile: true },
  { name: 'w1024', width: 1024, height: 768, mobile: false },
  { name: 'w1600', width: 1600, height: 900, mobile: false },
];

export const SCHEMES = ['light', 'dark'];

// 「くわしく」を開く。開く前後の位置を比べるので、操作は open という名前で分けておく
async function openDetails(page) {
  await page.locator('.start-details > summary').click();
  await page.waitForFunction(() => document.querySelector('.start-details').open);
}

async function uploadPhoto(page) {
  await page.setInputFiles('#file-input', path.join(assets, 'kiwi-example-before.png'));
  await page.locator('#edit-canvas').waitFor({ state: 'visible' });
  // プレビューの絵が描けるまで（保存ボタンが押せる＝読み込み中ではない）
  await page.waitForFunction(() => !document.querySelector('#save-btn').disabled && !document.querySelector('#editor').hidden);
  await page.waitForTimeout(300);
}

async function tapPhoto(page) {
  await uploadPhoto(page);
  const box = await page.locator('#edit-canvas').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => !document.querySelector('#undo-btn').disabled);
  await page.waitForTimeout(300);
}

async function chooseVideo(page) {
  await page.setInputFiles('#video-file', path.join(assets, 'kiwi-example-before.mp4'));
  await page.waitForFunction(() => document.querySelector('#vpage').dataset.view === 'range');
  await page.waitForFunction(() => document.querySelector('#source-video').readyState >= 2);
}

async function decideRange(page) {
  await chooseVideo(page);
  await page.locator('#decide-btn').click();
  await page.waitForFunction(() => document.querySelector('#vpage').dataset.view === 'tap');
  // 点を打つフレームの登録が終わるまで（js/video/preview.js が data-state を ready にする）
  await page.waitForFunction(() => document.querySelector('#frame-panels .vcanvas-wrap')?.dataset.state === 'ready', null, { timeout: 15_000 });
  // 真ん中に 1 点打って、偽物のマスク（真ん中の楕円）が重なるまで
  const canvas = page.locator('#frame-panels .frame-panel canvas').first();
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForResponse((r) => r.url().endsWith('/preview'));
  await page.waitForTimeout(500);
}

// name はファイル名になる。open があるものは「操作の前後で外の物が動かないか」も調べる（scope はその操作の場所）
export const SCREENS = [
  { name: 'home', path: '/index.html' },
  { name: 'home-details', path: '/index.html', open: openDetails, scope: '.start-details' },
  { name: 'photo-empty', path: '/app.html' },
  { name: 'photo-editing', path: '/app.html', setup: tapPhoto },
  { name: 'video-select', path: '/video.html' },
  { name: 'video-range', path: '/video.html', setup: chooseVideo },
  { name: 'video-tap', path: '/video.html', setup: decideRange },
];

// 数値チェックで数えない物。ここに足すときは理由を書く
export const IGNORE = {
  // はみ出してよい物
  overflow: [],
  // 文字にかぶせてよい物（飾り）
  occlusion: [],
  // 折り返しを調べるボタン
  // ファイルを選ぶ大きい枠（label の中に input[type=file]）もボタンとして扱う
  wrapSelector: 'button, .primary-btn, .ghost-btn, [role="button"], summary, label:has(> input[type="file"])',
  wrap: [],
  // 操作の前後で動いてよい物
  moved: [],
};
