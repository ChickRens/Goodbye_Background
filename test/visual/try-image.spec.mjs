// お試し画像: トップの「お試し画像で始める」が誰にでも出て、押すと焼き物の写真で写真の画面が開くこと。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const POTTERY = path.join(here, '..', '..', 'frontend', 'assets', 'try-pottery.jpg');

// 終わった A/B テスト（try-button）で A（ボタン無し）だった ID と B だった ID
const FORMER = {
  A: '00000000-0000-4000-8000-000000000000',
  B: '11111111-2222-4333-8444-555555555555',
};

async function openHome(page, clientId) {
  await page.addInitScript((id) => localStorage.setItem('goodbye-background:client-id', id), clientId);
  await page.goto('/index.html', { waitUntil: 'networkidle' });
}

for (const [side, clientId] of Object.entries(FORMER)) {
  test(`お試し: テストで ${side} だった人にもボタンが出て、焼き物の写真が開く`, async ({ page }) => {
    const experimentCalls = [];
    page.on('request', (r) => { if (r.url().endsWith('/track-experiment')) experimentCalls.push(r.postData()); });

    await openHome(page, clientId);
    const button = page.getByRole('button', { name: 'お試し画像で始める' });
    await expect(button).toBeVisible();
    // 小さい絵が壊れていない
    expect(await button.locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

    await button.click();
    await expect(page.getByText('お試し写真です。真ん中の花びんをタップしてみましょう')).toBeVisible();
    await expect(page.locator('#edit-canvas')).toBeVisible();
    // 一覧に入った写真（= アップロードしたファイル）が assets/try-pottery.jpg そのもの
    const opened = await page.locator('#strip img').evaluate(async (img) => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
    expect(Buffer.from(opened).equals(fs.readFileSync(POTTERY))).toBe(true);
    // リロードで二重に入らないよう、?try=1 は URL から消える
    expect(new URL(page.url()).search).toBe('');

    // テストは終わったので、もう何も記録しない（自分の写真を選んだときも）
    await page.setInputFiles('#file-input', POTTERY);
    await expect(page.locator('#strip img')).toHaveCount(2);
    await page.waitForLoadState('networkidle');
    expect(experimentCalls).toEqual([]);
  });
}
