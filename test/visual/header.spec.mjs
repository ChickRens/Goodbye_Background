// ヘッダー（ロゴ・写真｜動画・お問い合わせ）が、どの幅でも 1 行に収まり、画面の右にはみ出さないこと。
// 共通の検査（layout.spec.mjs）の幅は 320・375・390 の次が 1024 なので、その間で切れていても見つからなかった（2027-01-02）。
import { test, expect } from '@playwright/test';
import { load } from './page.mjs';

const PAGES = ['/index.html', '/app.html', '/video.html', '/privacy.html'];
// CSS の境目（340・360・440・500・720）の両側と、よくあるスマホの幅（344・375・390・402・412・430）
const WIDTHS = [320, 340, 341, 344, 359, 360, 375, 390, 400, 401, 402, 412, 420, 421, 430, 440, 441, 460, 472, 500, 501, 540, 719, 720, 760];

for (const path of PAGES) {
  test(`ヘッダーが右にはみ出さない: ${path}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'w1024-light', '大きさは下で変えるので、1 つの設定だけで調べる');
    await load(page, { name: 'header', path });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      const at = await page.evaluate(() => {
        const header = document.querySelector('.site-header, .app-header');
        const box = (sel) => header.querySelector(sel).getBoundingClientRect();
        const contact = header.querySelector('.contact-link');
        const shown = [...contact.children].filter((el) => getComputedStyle(el).display !== 'none');
        return {
          vw: document.documentElement.clientWidth,
          pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          logo: box('.wordmark, .app-home-link').toJSON(),
          kind: box('.kind-switch').toJSON(),
          contact: contact.getBoundingClientRect().toJSON(),
          shown: shown.length,
        };
      });
      const label = `幅 ${width}px`;
      expect.soft(at.contact.right, `${label}: お問い合わせの右端`).toBeLessThanOrEqual(at.vw);
      expect.soft(at.pageScroll, `${label}: 横スクロール`).toBeLessThanOrEqual(0);
      expect.soft(at.logo.right, `${label}: ロゴと切り替えが重ならない`).toBeLessThanOrEqual(at.kind.left);
      expect.soft(at.kind.right, `${label}: 切り替えとお問い合わせが重ならない`).toBeLessThanOrEqual(at.contact.left);
      expect.soft(at.logo.height, `${label}: ロゴが 1 行`).toBeLessThan(40);
      expect.soft(at.shown, `${label}: 文字かアイコンのどちらか 1 つを出す`).toBe(1);
    }
  });
}
