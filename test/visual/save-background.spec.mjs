// 保存する背景（透明 / 白）の選択: サーバーへ送る値と、保存されるファイルの名前・中身の形式。
// 絵そのもの（大きさ・白さ・縁の混ざり方）は Rust のテスト（white_jpeg_generator.rs）で確かめる。
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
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
