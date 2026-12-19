// スクリーンショットの差分: 基準画像（baseline.mjs で作る）と今の画面を比べる。
// 違いがあると、test-results/ と report/ に「基準・今・差分」の 3 枚が出る。
//
// ページ全体を 1 枚（fullPage）では撮らない。Chrome は全体を撮るときに画面の高さを一時的に変えるので、
// 画面の高さで大きさが決まる所（トップの 80svh など）が撮るたびに変わってしまう。
// 代わりに、画面 1 枚分ずつ下へスクロールして撮る（home-1.png, home-2.png, …）。人がスマホで見る絵と同じになる。
import { test, expect } from '@playwright/test';
import { SCREENS } from './screens.mjs';
import { load, settle } from './page.mjs';

// 1 画面あたりの最大枚数（長いページで撮りすぎないように）
const MAX_TILES = 8;

for (const screen of SCREENS) {
  test(`見た目: ${screen.name}`, async ({ page }) => {
    await load(page, screen);
    if (screen.open) {
      await screen.open(page);
      await settle(page);
    }
    const { total, vh } = await page.evaluate(() => ({
      total: document.documentElement.scrollHeight,
      vh: window.innerHeight,
    }));
    const tiles = Math.min(MAX_TILES, Math.ceil(total / vh));
    for (let i = 0; i < tiles; i++) {
      await page.evaluate((y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' }), i * vh);
      await settle(page);
      await expect.soft(page, `${screen.name} の ${i + 1} 枚目（上から ${i * vh}px）`).toHaveScreenshot(`${screen.name}-${i + 1}.png`);
    }
  });
}
