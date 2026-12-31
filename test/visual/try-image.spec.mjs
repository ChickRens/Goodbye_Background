// お試し画像: トップの「お試し画像で始める」が誰にでも出て、押すと焼き物の写真で写真の画面が開くこと。
// どのくらい使われたかの記録（js/try-usage.js）が、お試しと自分の写真を取り違えないこと。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '..', '..', 'frontend', 'assets');
const POTTERY = path.join(assets, 'try-pottery.jpg');

// 終わった A/B テスト（try-button）で A（ボタン無し）だった ID と B だった ID
const FORMER = {
  A: '00000000-0000-4000-8000-000000000000',
  B: '11111111-2222-4333-8444-555555555555',
};

async function openHome(page, clientId) {
  await page.addInitScript((id) => localStorage.setItem('goodbye-background:client-id', id), clientId);
  await page.goto('/index.html', { waitUntil: 'networkidle' });
}

/** /track-experiment に送った出来事を、送った順に集める */
function collectEvents(page) {
  const events = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/track-experiment')) return;
    const { experiment, variant, event } = r.postDataJSON();
    // ボタンは全員に出しているので、側はいつも b
    expect({ experiment, variant }).toEqual({ experiment: 'try-button', variant: 'b' });
    expect(r.headers()['client-id']).toBeTruthy();
    events.push(event);
  });
  return events;
}

async function tapAndSave(page) {
  await page.locator('#edit-canvas').click();
  await expect(page.locator('#undo-btn')).toBeEnabled();
  await save(page);
}

async function save(page) {
  await Promise.all([page.waitForEvent('download'), page.locator('#save-btn').click()]);
  await expect(page.locator('#save-btn')).toBeEnabled();
}

for (const [side, clientId] of Object.entries(FORMER)) {
  test(`お試し: テストで ${side} だった人にもボタンが出て、焼き物の写真が開く`, async ({ page }) => {
    const events = collectEvents(page);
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
    await expect.poll(() => events).toEqual(['exposure', 'try_click', 'try_upload']);
  });
}

test('お試しの記録: お試しの保存は、リロードしても送り直しても try_save。自分の写真は own_upload で、保存は数えない', async ({ page }) => {
  await openHome(page, FORMER.A);
  await page.getByRole('button', { name: 'お試し画像で始める' }).click();
  await expect(page.locator('#edit-canvas')).toBeVisible();
  const events = collectEvents(page);
  await expect(page.locator('#save-btn')).toBeEnabled();

  await tapAndSave(page);
  await save(page);
  await expect.poll(() => events).toEqual(['try_save', 'try_save']);

  // ブラウザ内の保存から復元した写真も、お試しのまま
  await page.waitForTimeout(500); // IndexedDB への書き込み（300ms まとめてから）を待つ
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.locator('#save-btn')).toBeEnabled();
  await save(page);
  await expect.poll(() => events).toEqual(['try_save', 'try_save', 'try_save']);

  // サーバー側で期限切れ → 自動で送り直した写真も、お試しのまま。送り直しは「写真が開いた」に数えない。失敗した保存も数えない
  // （{ times: 1 } は使わない。1 回で横取りが外れるのと送り直しの /upload が重なると、その通信が止まったままになることがある）
  let expired = true;
  await page.route((url) => url.pathname === '/save', (route) => {
    if (!expired) return route.continue();
    expired = false;
    return route.fulfill({ status: 404, json: { code: 'SESSION_NOT_FOUND' } });
  });
  const resent = page.waitForResponse((r) => r.url().includes('/upload'));
  await page.locator('#save-btn').click();
  await resent;
  await expect(page.locator('#undo-btn')).toBeDisabled();
  await expect(page.locator('#save-btn')).toBeEnabled();
  await tapAndSave(page);
  await expect.poll(() => events).toEqual(['try_save', 'try_save', 'try_save', 'try_save']);

  events.length = 0;
  await page.setInputFiles('#file-input', path.join(assets, 'kiwi-example-before.png'));
  await expect(page.locator('#strip img')).toHaveCount(2);
  await expect.poll(() => events).toEqual(['own_upload']);
  await expect(page.locator('#undo-btn')).toBeDisabled();
  await expect(page.locator('#save-btn')).toBeEnabled();
  await tapAndSave(page);
  await page.waitForTimeout(300);
  expect(events).toEqual(['own_upload']);
});
