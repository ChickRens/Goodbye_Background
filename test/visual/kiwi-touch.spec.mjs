// トップのキーウィ: 押す（クリック・タップ）とくすぐったがる。マウスを乗せただけでは動かない。スクロール・選択エリア・写真を選んで走り去る動きの邪魔をしないこと。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const PHOTO = path.join(here, '..', '..', 'frontend', 'assets', 'kiwi-example-before.png');
const HIT = '#start-kiwi [data-part="hit"]';

// ほかの検査と違い、動きを止めない
test.use({ contextOptions: { reducedMotion: 'no-preference' } });

// 着地して触れるようになるまで待つ
async function openLanded(page) {
  await page.goto('/index.html', { waitUntil: 'load' });
  await page.locator(HIT).waitFor({ state: 'attached' });
  await page.locator('#start-kiwi').scrollIntoViewIfNeeded();
}

// くすぐったがっているか（羽毛が舞っている）
const tickling = (page) => page.evaluate(() => document.querySelector('#start-kiwi [data-part="dust"]').childElementCount > 0);

// 体の真ん中の位置（画面の座標）
async function bodyPoint(page) {
  const box = await page.locator('#start-kiwi svg').boundingBox();
  return { x: box.x + ((150 - 20) / 340) * box.width, y: box.y + ((150 - 20) / 270) * box.height };
}

test('キーウィ: 押すとくすぐったがり、終わると止まる。続けて押してもページは移らない', async ({ page, hasTouch }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openLanded(page);
  const { x, y } = await bodyPoint(page);
  const url = page.url();
  const press = () => (hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await press();
  await expect.poll(() => tickling(page)).toBe(true);
  for (let i = 0; i < 5; i++) await press();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect.poll(() => tickling(page)).toBe(false);
  expect(page.url()).toBe(url);
  expect(errors).toEqual([]);
});

test('キーウィ: 登場の途中は触れない', async ({ page }) => {
  await page.goto('/index.html', { waitUntil: 'commit' });
  await page.locator('#start-kiwi').waitFor({ state: 'attached' });
  expect(await page.locator(HIT).count()).toBe(0);
});

test('キーウィ: 触れるのはキーウィの形の上だけで、スマホの絵・見出し・選択エリアには重ならない', async ({ page }) => {
  await openLanded(page);
  const r = await page.evaluate((sel) => {
    const hit = document.querySelector(sel);
    const box = hit.getBoundingClientRect();
    const over = ['.start h1', '.start h1 + p', '#start-zone', '#start-try', '.start-details'].filter((s) => {
      const b = document.querySelector(s).getBoundingClientRect();
      return b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top;
    });
    const phone = document.querySelector('.popout-phone').getBoundingClientRect();
    const at = (x, y) => document.elementFromPoint(x, y) === hit;
    return { over, size: [box.width, box.height].map(Math.round), phoneHit: at(phone.left + phone.width / 2, phone.top + phone.height / 2), cornerHit: at(box.right - 2, box.top + 2), cursor: getComputedStyle(hit).cursor };
  }, HIT);
  expect(r.over).toEqual([]);
  expect(r.phoneHit).toBe(false);
  expect(r.cornerHit).toBe(false); // くちばしの上の空いた所
  expect(r.cursor).toBe('auto');
  expect(Math.min(...r.size)).toBeGreaterThanOrEqual(40); // 指で押せる大きさ
});

test('キーウィ: マウスを乗せただけ・通り過ぎただけでは動かず、クリックすると動く', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'マウスの端末だけ');
  await openLanded(page);
  const { x, y } = await bodyPoint(page);
  await page.mouse.move(2, 2);
  await page.mouse.move(x, y, { steps: 5 });
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(200);
    expect(await tickling(page)).toBe(false);
  }
  await page.mouse.move(2, 2, { steps: 5 });
  await page.mouse.move(x, y, { steps: 5 });
  expect(await tickling(page)).toBe(false);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => tickling(page)).toBe(true);
});

test('キーウィ: 上から指を滑らせるとスクロールし、くすぐったがらない', async ({ page, context, hasTouch }) => {
  test.skip(!hasTouch, 'タッチの端末だけ');
  await openLanded(page);
  const { x, y } = await bodyPoint(page);
  const before = await page.evaluate(() => scrollY);
  const cdp = await context.newCDPSession(page);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [{ x, y }]);
  for (let i = 1; i <= 8; i++) await send('touchMove', [{ x, y: y - i * 15 }]);
  await send('touchEnd', []);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 40);
  expect(await tickling(page)).toBe(false);
});

test('キーウィ: くすぐったがっている途中に写真を選んでも、走り去って写真の画面へ移る', async ({ page }) => {
  await openLanded(page);
  await page.evaluate((sel) => document.querySelector(sel).dispatchEvent(new MouseEvent('click', { bubbles: true })), HIT);
  await expect.poll(() => tickling(page)).toBe(true);
  await page.setInputFiles('#start-input', PHOTO);
  await page.waitForURL(/app\.html/);
});

test.describe('動きを減らす設定', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('キーウィ: 触れる範囲が無く、触っても動かない', async ({ page }) => {
    await page.goto('/index.html', { waitUntil: 'load' });
    await page.locator('#start-kiwi svg').waitFor();
    expect(await page.locator(HIT).count()).toBe(0);
  });
});
