// ホームの例（写真・動画）: 1 画面に 1 つずつ見えること、ボタンに見える枠線が無いこと、絵が十分に大きいこと。
import { test, expect } from '@playwright/test';
import { load } from './page.mjs';
import { onePerScreen } from './checks.mjs';

const HOME = { name: 'home', path: '/index.html' };

// 画面の大きさと、絵 1 枚の幅の下限（px）。下限は 1 画面に 2 つ並べていたときの幅（2026-12-31 まで）より大きい値。
// fits: false は、文字と絵が 1 画面に入りきらない低い画面。切らずに、例のほうを高くする
const SIZES = [
  { width: 320, height: 568, min: 160 },
  { width: 375, height: 667, min: 220 },
  { width: 390, height: 664, min: 220 }, // iPhone の Safari で上下のバーが出ているとき
  { width: 768, height: 1024, min: 450 },
  { width: 844, height: 340, min: 200 }, // 横向きのスマホ（高さが足りないので、1 画面に収まるほうを優先する）
  { width: 900, height: 880, min: 360 },
  { width: 1024, height: 768, min: 400 },
  { width: 1080, height: 700, min: 300 },
  { width: 1280, height: 720, min: 320 },
  { width: 1366, height: 768, min: 330 },
  { width: 1520, height: 736, min: 330 },
  { width: 1920, height: 1080, min: 400 },
  { width: 1366, height: 320, min: 240, fits: false },
];

for (const { width, height, min, fits = true } of SIZES) {
  test(`例: ${width}x${height} で 1 画面に 1 つずつ`, async ({ page }, info) => {
    test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
    await page.setViewportSize({ width, height });
    await load(page, HOME);
    const { problems, examples } = await page.evaluate(onePerScreen);
    expect(problems).toEqual([]);
    expect(examples.map((e) => e.name)).toEqual(['example-photo', 'example-video']);
    for (const e of examples) {
      if (fits) expect.soft(e.overPx, `${e.name} が 1 画面に収まる`).toBeLessThanOrEqual(1);
      for (const w of e.photoWidths) expect.soft(w, `${e.name} の絵の幅`).toBeGreaterThanOrEqual(min);
    }
  });
}

// パソコンの 2 列（幅 1080px 以上）: 文字の組と絵の組を同じ幅（1:1）にし、見出しは 1 行、左右の端はヘッダーとそろえる
for (const width of [1080, 1280, 1366, 1520, 1920, 2560]) {
  test(`例: 幅 ${width}px で文字と絵が 1:1`, async ({ page }, info) => {
    test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
    await page.setViewportSize({ width, height: Math.round(width * 0.55) });
    await load(page, HOME);
    const { examples } = await page.evaluate(onePerScreen);
    for (const e of examples) {
      expect.soft(Math.abs(e.textGroup - e.pictureGroup), `${e.name}: 文字 ${e.textGroup}px と絵 ${e.pictureGroup}px`).toBeLessThanOrEqual(1);
      expect.soft(e.headingPx, `${e.name} の見出しの大きさ`).toBe(48);
      expect.soft(e.headingLines, `${e.name} の見出しの行数`).toBe(1);
    }
    const edges = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      return { logo: r('.wordmark').left, text: r('#example-photo .showcase-text').left, video: r('#example-video .photo').left };
    });
    expect.soft(Math.abs(edges.text - edges.logo), '写真の例の文字とロゴの左端').toBeLessThanOrEqual(1);
    expect.soft(Math.abs(edges.video - edges.logo), '動画の例の絵とロゴの左端').toBeLessThanOrEqual(1);
  });
}

// ヘッダーはスクロールしても上に残り、例はその下にちょうど 1 つ見える（2027-01-01 のオーナーの依頼）
for (const { width, height } of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 1520, height: 736 }, { width: 1920, height: 1080 }]) {
  test(`ヘッダー: ${width}x${height} で常に上に出る`, async ({ page }, info) => {
    test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
    await page.setViewportSize({ width, height });
    await load(page, HOME);
    for (const id of ['example-photo', 'example-video']) {
      const at = await page.evaluate((target) => {
        const el = document.getElementById(target);
        el.scrollIntoView({ block: 'start', behavior: 'instant' });
        const header = document.querySelector('.site-header');
        const h = header.getBoundingClientRect();
        const e = el.getBoundingClientRect();
        const logo = document.querySelector('.wordmark').getBoundingClientRect();
        const front = document.elementFromPoint(logo.left + logo.width / 2, logo.top + logo.height / 2);
        return {
          scrolled: window.scrollY, headerTop: h.top, headerBottom: h.bottom, inFront: header.contains(front),
          background: getComputedStyle(header).backgroundColor, top: e.top, bottom: e.bottom,
        };
      }, id);
      expect(at.scrolled, `${id} までスクロールした`).toBeGreaterThan(0);
      expect.soft(at.headerTop, `${id}: ヘッダーの上端`).toBe(0);
      expect.soft(at.inFront, `${id}: ロゴが手前に見える`).toBe(true);
      expect.soft(at.background, `${id}: 背景が透けない`).toMatch(/^rgb\(/);
      expect.soft(Math.abs(at.top - at.headerBottom), `${id}: ヘッダーのすぐ下から始まる`).toBeLessThanOrEqual(1);
      expect.soft(at.bottom, `${id}: 下まで見える`).toBeLessThanOrEqual(height + 1);
    }
  });
}

test('ヘッダー: 横向きのスマホのような低い画面では固定しない', async ({ page }, info) => {
  test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
  await page.setViewportSize({ width: 844, height: 340 });
  await load(page, HOME);
  const bottom = await page.evaluate(() => {
    document.getElementById('example-photo').scrollIntoView({ block: 'start', behavior: 'instant' });
    return document.querySelector('.site-header').getBoundingClientRect().bottom;
  });
  expect(bottom).toBeLessThanOrEqual(0);
});

test('例: 説明の続きはパソコンの 2 列でだけ出す', async ({ page }, info) => {
  test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
  await page.setViewportSize({ width: 375, height: 667 });
  await load(page, HOME);
  for (const more of await page.locator('.showcase-more').all()) await expect(more).toBeHidden();
  await page.setViewportSize({ width: 1520, height: 736 });
  for (const more of await page.locator('.showcase-more').all()) await expect(more).toBeVisible();
});

test('最初の画面: パソコンで「くわしく」までスクロールせずに見える', async ({ page }, info) => {
  test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
  await page.setViewportSize({ width: 1520, height: 736 });
  await load(page, HOME);
  const bottom = await page.evaluate(() => document.querySelector('.start-details summary').getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(736);
});

test('例: 動画が再生できないときは、空の画面を残さず写真の例だけになる', async ({ page }) => {
  await page.route('**/*.mp4', (route) => route.abort());
  await load(page, HOME);
  await expect(page.locator('#example-video')).toBeHidden();
  const { problems, examples } = await page.evaluate(onePerScreen);
  expect(problems).toEqual([]);
  expect(examples.map((e) => e.name)).toEqual(['example-photo']);
  const gap = await page.evaluate(() => {
    const photo = document.querySelector('#example-photo').getBoundingClientRect();
    return document.querySelector('.showcase ~ p').getBoundingClientRect().top - photo.bottom;
  });
  expect(gap).toBeLessThanOrEqual(1);
});
