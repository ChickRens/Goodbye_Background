// 待っている間と終わったときの知らせ:
// - 動画のダウンロードは、ファイルが全部届いてから「ダウンロードが完了しました」を出す（届かなければ出さない）
// - 写真の保存も同じ文。どちらのトーストにもキーウィを出さない
// - お試しの写真の案内は、写真が開いてタップできるようになってから出す
// - アップロード中は、編集画面の場所に「アップロードしています」と出す
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { SCREENS } from './screens.mjs';
import { load } from './page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '..', '..', 'frontend', 'assets');
const PHOTO = path.join(assets, 'kiwi-example-before.png');
const VIDEO = fs.readFileSync(path.join(assets, 'kiwi-example-after.mp4'));

const DONE = 'ダウンロードが完了しました';
const TRY_HINT = 'お試し写真です。真ん中の花びんをタップしてみましょう';
const EMPTY = '画像をアップロードすると、ここに編集画面が表示されます。';
const UPLOADING = '写真をアップロードしています…';

const toast = (page) => page.locator('.toast-card');
/** 今この瞬間に出ていないこと（toHaveCount(0) は、出ていたトーストが自動で消えるのを待って合格してしまう） */
const expectNone = async (locator) => expect(await locator.count()).toBe(0);
const is = (pathname) => (url) => url.pathname === pathname;

/** 好きな時に開けられる門。await gate.opened で待ち、gate.open() で通す */
function createGate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
}

// ---------- 動画のダウンロード ----------

/**
 * R2 の代わり。サイトとは別のオリジンで動画を返す。R2 と同じく、CORS のヘッダーは Origin が付いた
 * リクエストにだけ付ける（<video> の読み込みには付かない。その応答をキャッシュから使い回すと fetch が失敗する）。
 * mode: ok = 最後まで返す / no-cors = CORS で断る / cut = 途中で切れる
 */
async function startR2({ mode = 'ok', gate = null } = {}) {
  const fetches = []; // ページの fetch（Origin 付き）
  const server = http.createServer(async (req, res) => {
    if (req.headers.origin) fetches.push(req.url);
    const headers = {
      'Content-Type': 'video/mp4',
      'Content-Length': VIDEO.length,
      'Content-Disposition': 'attachment; filename="cutout-1fced6f9.mp4"',
      'Last-Modified': 'Fri, 01 Jan 2021 00:00:00 GMT',
      'Cache-Control': 'max-age=600',
    };
    if (req.headers.origin && mode !== 'no-cors') headers['Access-Control-Allow-Origin'] = req.headers.origin;
    res.writeHead(200, headers);
    if (!req.headers.origin) return res.end(VIDEO);
    res.write(VIDEO.subarray(0, VIDEO.length / 2));
    if (gate) await gate.opened;
    if (mode === 'cut') return res.destroy();
    return res.end(VIDEO.subarray(VIDEO.length / 2));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const disposition = encodeURIComponent('attachment; filename="cutout-1fced6f9.mp4"');
  return {
    fetches,
    url: `http://127.0.0.1:${server.address().port}/output.mp4?response-content-disposition=${disposition}&X-Amz-Signature=x`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

const r2Test = test.extend({
  // 使い終わった R2 の代わりを必ず止める
  r2: async ({}, use) => {
    const running = [];
    await use(async (options) => {
      const r2 = await startR2(options);
      running.push(r2);
      return r2;
    });
    running.forEach((r2) => r2.close());
  },
});

/** ブラウザに任せたダウンロード（別のタブで開いたリンク）を集める。ページが保存した分（blob:）は入らない */
function collectBrowserDownloads(context) {
  const urls = [];
  const watch = (p) => p.on('download', (d) => { if (!d.url().startsWith('blob:')) urls.push(d.url()); });
  context.pages().forEach(watch);
  context.on('page', watch);
  return urls;
}

/** 動画の画面を、切り抜きが完成した所まで進める */
async function finishVideo(page, downloadUrl) {
  await load(page, SCREENS.find((s) => s.name === 'video-tap'));
  await page.route((url) => /^\/video-jobs\/[^/]+$/.test(url.pathname), (route) => route.fulfill({
    json: { phase: 'done', progress: null, failure_code: null, quota_refunded: false, download_url: downloadUrl, remaining_today: 2 },
  }));
  // 320px では「次へ」が画面の外にはみ出していて押せない（layout.spec.mjs が知らせる別の崩れ）ので、位置に頼らず押す
  await page.locator('#next-btn').dispatchEvent('click');
  await expect(page.locator('#send-btn')).toBeEnabled();
  await page.locator('#send-btn').click();
  await expect(page.locator('#download-link')).toBeVisible();
  // 横取り（page.route）の間はブラウザのキャッシュが止まるので、外してから結果の動画を読み直す。
  // 本番と同じく「<video> が読んだ応答がキャッシュにある」状態でダウンロードさせる
  await page.unrouteAll();
  await page.locator('#result-video').evaluate((v) => new Promise((resolve) => {
    v.addEventListener('canplaythrough', resolve, { once: true });
    v.load();
  }));
}

r2Test('動画: 全部届いてからトーストを出す。届くまではボタンに進み具合を出し、二重に押しても 1 回だけ', async ({ page, r2 }) => {
  const gate = createGate();
  const storage = await r2({ gate });
  await finishVideo(page, storage.url);
  const button = page.locator('#download-link');
  const downloads = [];
  page.on('download', (d) => downloads.push(d));

  await button.click();
  await expect(button).toHaveText('ダウンロード中 50%');
  await button.click({ force: true }); // aria-disabled なので、force が無いと押せるまで待ってしまう
  await page.waitForTimeout(500);
  await expectNone(toast(page));
  expect(downloads).toHaveLength(0);

  gate.open();
  await expect(toast(page)).toHaveText(DONE);
  await expect(button).toHaveText('ダウンロード');
  await expect.poll(() => downloads.length).toBe(1);
  expect(downloads[0].suggestedFilename()).toBe('cutout-1fced6f9.mp4');
  expect(fs.readFileSync(await downloads[0].path()).equals(VIDEO)).toBe(true);
  expect(storage.fetches).toHaveLength(1);

  // もう一度押せば、もう一度保存できる
  await button.click();
  await expect.poll(() => downloads.length).toBe(2);
});

r2Test('動画: ダウンロード中に「別の動画を切り抜く」を押しても、頼んだ動画は最後まで保存する', async ({ page, r2 }) => {
  const gate = createGate();
  const storage = await r2({ gate });
  await finishVideo(page, storage.url);
  await page.locator('#download-link').click();
  await expect(page.locator('#download-link')).toHaveText('ダウンロード中 50%');
  await page.locator('#restart-btn').click();
  await expect(page.locator('#select-btn')).toBeVisible();
  // 次の動画のボタンに、前の動画の進み具合を残さない
  await expect(page.locator('#download-link')).toHaveText('ダウンロード');

  const download = page.waitForEvent('download');
  gate.open();
  expect((await download).suggestedFilename()).toBe('cutout-1fced6f9.mp4');
  await expect(toast(page)).toHaveText(DONE);
});

r2Test('動画: ページから受け取れない（CORS）ときは、ブラウザのダウンロードに任せ、完了とは言わない', async ({ page, context, r2 }) => {
  const storage = await r2({ mode: 'no-cors' });
  const byBrowser = collectBrowserDownloads(context);
  await finishVideo(page, storage.url);
  await page.locator('#download-link').click();
  await expect.poll(() => byBrowser.length).toBe(1);
  await expect(page.locator('#download-link')).toHaveText('ダウンロード');
  await page.waitForTimeout(500);
  await expectNone(toast(page));
  expect(new URL(page.url()).pathname).toBe('/video.html');
  // 次からは、だめだと分かっている受け取り方を試さない
  await page.locator('#download-link').click();
  await expect.poll(() => byBrowser.length).toBe(2);
  expect(storage.fetches).toHaveLength(1);
});

r2Test('動画: 長く待ってから途中で切れたら、もう一度押してもらう（自動で開くとブラウザに止められる）', async ({ page, context, r2 }) => {
  const gate = createGate();
  const storage = await r2({ mode: 'cut', gate });
  const byBrowser = collectBrowserDownloads(context);
  await finishVideo(page, storage.url);
  await page.locator('#download-link').click();
  await expect(page.locator('#download-link')).toHaveText('ダウンロード中 50%');
  await page.waitForTimeout(5500); // 押したことの有効期限（Chrome は 5 秒）が切れるまで
  gate.open();
  await expect(toast(page)).toHaveText('ダウンロードできませんでした。もう一度「ダウンロード」を押してください');
  await expect(page.locator('#download-link')).toHaveText('ダウンロード');
  expect(byBrowser).toHaveLength(0);
  await page.locator('#download-link').click();
  await expect.poll(() => byBrowser.length).toBe(1);
});

r2Test('動画: 次の動画に移った後で切れたら、前の動画が保存できなかったことを伝える', async ({ page, r2 }) => {
  const gate = createGate();
  const storage = await r2({ mode: 'cut', gate });
  await finishVideo(page, storage.url);
  await page.locator('#download-link').click();
  await expect(page.locator('#download-link')).toHaveText('ダウンロード中 50%');
  await page.locator('#restart-btn').click();
  gate.open();
  await expect(toast(page)).toHaveText('前の動画をダウンロードできませんでした');
});

// ---------- キーウィを消した所 ----------

r2Test('キーウィ: 動画を選ぶボタンと、完成の欄には出さない', async ({ page, r2 }) => {
  const storage = await r2();
  await load(page, { path: '/video.html' });
  await expect(page.locator('#select-btn')).toBeVisible();
  await expect(page.locator('#select-btn').locator('.kiwi')).toHaveCount(0);
  await finishVideo(page, storage.url);
  await expect(page.locator('#job-done').locator('.kiwi')).toHaveCount(0);
});

test('キーウィ: 写真の読み込み・保存を待つ間も、下の操作の欄には出さず、画像の上の文で知らせる', async ({ page }) => {
  const preview = createGate();
  const completed = createGate();
  await page.route(is('/get-preview'), async (route) => { await preview.opened; await route.continue(); });
  await page.route(is('/get-completed'), async (route) => { await completed.opened; await route.continue(); });
  await load(page, { path: '/app.html' });
  // 写真を選ぶ前のキーウィは残す
  await expect(page.locator('#dropzone svg').first()).toBeVisible();

  await page.setInputFiles('#file-input', PHOTO);
  await expect(page.locator('#edit-status')).toHaveText('画像を読み込み中…');
  await expect(page.locator('#editor .kiwi')).toHaveCount(0);
  preview.open();
  await expect(page.locator('#edit-status')).toHaveText('残したいところをタップしてください');
  await page.locator('#save-btn').click();
  await expect(page.locator('#edit-status')).toHaveText('ダウンロード準備中…');
  await expect(page.locator('#editor .kiwi')).toHaveCount(0);
  completed.open();
  await expect(page.locator('#edit-status')).toHaveText('保存しました');
});

test('写真: 保存のトーストは動画と同じ文で、キーウィの代わりにアイコン。失敗のトーストのキーウィは残す', async ({ page }) => {
  await load(page, SCREENS.find((s) => s.name === 'photo-editing'));
  await Promise.all([page.waitForEvent('download'), page.locator('#save-btn').click()]);
  await expect(toast(page)).toHaveText(DONE);
  await expect(toast(page).locator('svg')).toHaveCount(0);
  await expect(toast(page).locator('.toast-icon')).toBeVisible();

  await page.locator('.toast-close').click();
  await expect(toast(page)).toHaveCount(0);
  await page.route(is('/save'), (route) => route.fulfill({ status: 500, json: { code: 'X' } }));
  await page.locator('#save-btn').click();
  await expect(toast(page)).toContainText('保存に失敗しました');
  await expect(toast(page).locator('.toast-kiwi svg')).toHaveCount(1);
});

// ---------- お試しの写真の案内 ----------

test('お試し: 案内は、写真が開いてタップできるようになってから出す', async ({ page }) => {
  const upload = createGate();
  const preview = createGate();
  await page.route(is('/upload'), async (route) => { await upload.opened; await route.continue(); });
  await page.route(is('/get-preview'), async (route) => { await preview.opened; await route.continue(); });
  await page.goto('/app.html?try=1');
  await expect(page.locator('#strip img')).toHaveCount(1);
  await page.waitForTimeout(300);
  await expectNone(toast(page));
  upload.open();
  await expect(page.locator('#edit-status')).toHaveText('画像を読み込み中…');
  await page.waitForTimeout(300);
  await expectNone(toast(page));
  preview.open();
  await expect(toast(page)).toHaveText(TRY_HINT);
  await expect(page.locator('#edit-status')).toHaveText('残したいところをタップしてください');
});

test('お試し: アップロードに失敗したら案内は出さない。その後に自分の写真を開いても出さない', async ({ page }) => {
  let fail = true;
  await page.route(is('/upload'), (route) => (fail ? route.fulfill({ status: 500, json: { code: 'X' } }) : route.continue()));
  await page.goto('/app.html?try=1');
  await expect(page.locator('.toast-danger')).toContainText('アップロードに失敗しました');
  await expectNone(page.getByText(TRY_HINT));
  fail = false;
  await page.setInputFiles('#file-input', PHOTO);
  await expect(page.locator('#edit-status')).toHaveText('残したいところをタップしてください');
  await page.waitForTimeout(300);
  await expectNone(page.getByText(TRY_HINT));
});

test('お試し: 開く前に別の写真を開いたら、案内は出さない', async ({ page }) => {
  await load(page, { path: '/app.html' });
  await page.setInputFiles('#file-input', PHOTO);
  await expect(page.locator('#edit-status')).toHaveText('残したいところをタップしてください');
  await page.waitForTimeout(500); // ブラウザ内の保存（300ms まとめてから）を待つ

  const upload = createGate();
  await page.route(is('/upload'), async (route) => { await upload.opened; await route.continue(); });
  await page.goto('/app.html?try=1');
  await expect(page.locator('#strip img')).toHaveCount(2);
  await page.locator('.strip-thumb').first().click();
  await expect(page.locator('#edit-status')).toHaveText('残したいところをタップしてください');
  const uploaded = page.waitForResponse((r) => r.url().endsWith('/upload'));
  upload.open();
  await uploaded;
  await page.waitForTimeout(300);
  await expectNone(page.getByText(TRY_HINT));
});

// ---------- アップロード中の文 ----------

test('アップロード中: 始まったらすぐ文を変え、失敗したら元の文に戻す', async ({ page }) => {
  const upload = createGate();
  await page.route(is('/upload'), async (route) => { await upload.opened; await route.fulfill({ status: 500, json: { code: 'X' } }); });
  await load(page, { path: '/app.html' });
  const hint = page.locator('#empty-hint');
  await expect(hint).toHaveText(EMPTY);
  await page.setInputFiles('#file-input', PHOTO);
  await expect(hint).toHaveText(UPLOADING);
  await expect(hint).toBeVisible();
  upload.open();
  await expect(toast(page)).toContainText('アップロードに失敗しました');
  await expect(hint).toHaveText(EMPTY);
  await expect(hint).toBeVisible();
});

test('アップロード中: 何枚か選んだら、1 枚が失敗しても、残りを送っている間は文を戻さない', async ({ page }) => {
  const second = createGate();
  let count = 0;
  await page.route(is('/upload'), async (route) => {
    count += 1;
    if (count === 1) return route.fulfill({ status: 500, json: { code: 'X' } });
    await second.opened;
    return route.continue();
  });
  await load(page, { path: '/app.html' });
  await page.setInputFiles('#file-input', [PHOTO, path.join(assets, 'try-pottery.jpg')]);
  await expect(toast(page)).toContainText('アップロードに失敗しました');
  await expect(page.locator('#empty-hint')).toHaveText(UPLOADING);
  second.open();
  await expect(page.locator('#edit-canvas')).toBeVisible();
  await expect(page.locator('#empty-hint')).toBeHidden();
});

test('アップロード中: お試しの写真は、写真を取ってくる間から文を変える。取れなければ元に戻す', async ({ page }) => {
  const photo = createGate();
  await page.route(is('/assets/try-pottery.jpg'), async (route) => { await photo.opened; await route.fulfill({ status: 500 }); });
  await page.goto('/app.html?try=1');
  await expect(page.locator('#empty-hint')).toHaveText(UPLOADING);
  photo.open();
  await expect(toast(page)).toContainText('お試しの写真を読み込めませんでした');
  await expect(page.locator('#empty-hint')).toHaveText(EMPTY);
});
