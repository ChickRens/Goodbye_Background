// 表示崩れの検査の設定。使い方は README.md。
import { defineConfig } from '@playwright/test';
import { VIEWPORTS, SCHEMES } from './screens.mjs';

const PORT = Number(process.env.VT_PORT || 4173);

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs/,
  // 基準画像は git に入れない（baseline.mjs が比べたいブランチから毎回作る。理由は README.md）
  snapshotPathTemplate: '{testDir}/.baseline/{projectName}/{arg}{ext}',
  outputDir: 'test-results',
  reporter: [['list'], ['html', { outputFolder: 'report', open: 'never' }]],
  fullyParallel: true,
  retries: 0,
  timeout: 60_000,
  expect: {
    toHaveScreenshot: {
      // 同じマシン・同じブラウザで撮り比べるので、ほぼ 1 画素も違わないはず。字のにじみ程度の揺れだけ許す
      maxDiffPixels: 30,
      threshold: 0.15,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // 動きを止めた状態で撮る（キーウィ・トップの演出はこの設定で最後の場面に止まる）
    // （この版の @playwright/test は use.reducedMotion を読まないので contextOptions に書く）
    contextOptions: { reducedMotion: 'reduce' },
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    deviceScaleFactor: 1,
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  },
  projects: VIEWPORTS.flatMap((v) =>
    SCHEMES.map((scheme) => ({
      name: `${v.name}-${scheme}`,
      use: {
        viewport: { width: v.width, height: v.height },
        isMobile: v.mobile,
        hasTouch: v.mobile,
        colorScheme: scheme,
      },
    })),
  ),
  webServer: {
    command: `node stub-server.mjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/index.html`,
    reuseExistingServer: false,
    env: { ...process.env },
    stdout: 'ignore',
  },
});
