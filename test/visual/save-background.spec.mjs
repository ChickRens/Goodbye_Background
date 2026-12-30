// 保存する背景（透明 / 白）の選択: サーバーへ送る値と、保存されるファイルの名前・中身の形式。
// 絵そのもの（大きさ・白さ・縁の混ざり方）は Rust のテスト
// （white_jpeg_generator.rs・segment_service.rs・segmenter_sam2.rs）で確かめる。
import fs from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { PNG } from 'pngjs';
import { SCREENS } from './screens.mjs';
import { load } from './page.mjs';

const editing = SCREENS.find((s) => s.name === 'photo-editing');

/** 保存ボタンを押し、/save に送った背景と、保存されたファイルの名前・先頭のバイトを返す */
async function save(page) {
  const [request, download] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/save')),
    page.waitForEvent('download'),
    page.locator('#save-btn').click(),
  ]);
  const head = fs.readFileSync(await download.path()).subarray(0, 4);
  await expect(page.locator('#save-btn')).toBeEnabled();
  return { background: request.postDataJSON().background, name: download.suggestedFilename(), head };
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

test('保存: 何も選ばなければ透明の WebP', async ({ page }) => {
  await load(page, editing);
  await expect(page.getByRole('radiogroup', { name: '保存する画像の背景' }).getByRole('radio', { name: '透明' })).toBeChecked();
  const saved = await save(page);
  expect(saved.background).toBe('transparent');
  expect(saved.name).toBe('kiwi-example-before_cropped.webp');
  expect(saved.head.toString()).toBe('RIFF');
});

test('保存: 白を選ぶと JPEG。続けて保存しても、写真を足しても、選んだまま', async ({ page }) => {
  await load(page, editing);
  await page.locator('.save-bg-option', { hasText: '白' }).click();
  for (let i = 0; i < 2; i++) {
    const saved = await save(page);
    expect(saved.background).toBe('white');
    expect(saved.name).toBe('kiwi-example-before_cropped.jpg');
    expect(saved.head.subarray(0, 3)).toEqual(JPEG);
    if (i === 0) await editing.setup(page); // 2 枚目を足して開く
  }
  await page.locator('.save-bg-option', { hasText: '透明' }).click();
  expect((await save(page)).name).toBe('kiwi-example-before_cropped.webp');
});

test('保存: キーボードの矢印で切り替えられる', async ({ page }) => {
  await load(page, editing);
  await page.getByRole('radio', { name: '透明' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: '白' })).toBeChecked();
  expect((await save(page)).background).toBe('white');
});

/** 縮小版を先に送る大きさ（長辺 2048px 超・1MB 以上）の不透明な写真。上の 300 行だけ雑音にして、ファイルを大きくする */
function largePhoto() {
  const png = new PNG({ width: 2400, height: 1600, colorType: 2 });
  randomFillSync(png.data, 0, 2400 * 300 * 4);
  return { name: 'large.png', mimeType: 'image/png', buffer: PNG.sync.write(png, { colorType: 2 }) };
}

// 元の写真を裏で送っている途中に白で保存しても、届く前の小さい縮小版で JPEG を作らせないこと。
test('保存: 大きい写真に点を打ってすぐ白で保存すると、元の写真が届いてから白で保存する', async ({ page }) => {
  await load(page, { path: '/app.html' });
  const calls = [];
  page.on('request', (r) => { if (r.url().endsWith('/save')) calls.push('保存'); });
  let arrive;
  const arrived = new Promise((resolve) => { arrive = resolve; });
  await page.route((url) => url.pathname === '/upload-original', async (route) => {
    calls.push('元の写真を送り始めた');
    await arrived;
    calls.push('元の写真が届いた');
    await route.fulfill({ status: 204 });
  });

  await page.setInputFiles('#file-input', largePhoto());
  await expect(page.locator('#save-btn')).toBeEnabled();
  await page.locator('#edit-canvas').click();
  await expect(page.locator('#undo-btn')).toBeEnabled();
  await page.locator('.save-bg-option', { hasText: '白' }).click();
  const saving = save(page);
  await page.waitForTimeout(500);
  expect(calls).toEqual(['元の写真を送り始めた']);
  arrive();

  const saved = await saving;
  expect(calls).toEqual(['元の写真を送り始めた', '元の写真が届いた', '保存']);
  expect(saved.background).toBe('white');
  expect(saved.name).toBe('large_cropped.jpg');
  expect(saved.head.subarray(0, 3)).toEqual(JPEG);
});
