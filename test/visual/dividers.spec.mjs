// 編集画面（写真・動画）の区切り。面と面の間は、太い 1 色の線（--panel-gap・--ground）で分ける。
// - ヘッダーの下だけは、トップのヘッダーと同じ細い線（1px・--line）
// - ヘッダーと面は同じ色。線はグラデーションにしない
// - 編集する所（写真・フレーム）と編集のボタン、写真の一覧は 1 つの面にして、線を入れない
// - 画面の端には、線も丸みも付けない。丸いのは、PC の動画の画面で面どうしが向き合う内側の角だけ（ヘッダーの細い線に当たる所も丸い）
// - スマホの下に固定したボタンの帯の上に線は無く、「次へ」が画面に収まる
import { test, expect } from '@playwright/test';
import { SCREENS } from './screens.mjs';
import { load } from './page.mjs';

const PC = 900;
const NO_LINE = [0, 0, 0, 0];
const SQUARE = [0, 0, 0, 0];

/** 見えている面の、位置・線の太さ（上右下左）・角の丸み（左上・右上・右下・左下）・色 */
const look = (page, selector) => page.locator(selector).evaluate((el) => {
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    left: r.left, right: r.right, top: r.top, bottom: r.bottom,
    borders: ['Top', 'Right', 'Bottom', 'Left'].map((side) => parseFloat(s[`border${side}Width`])),
    radii: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(parseFloat),
    color: s.backgroundColor,
    image: s.backgroundImage,
    line: s.borderBottomColor,
  };
});
const looks = (page, ...selectors) => Promise.all(selectors.map((s) => look(page, s)));

/** tokens の値を、計算後の値（px の数・rgb）で返す */
const tokens = (page) => page.evaluate(() => {
  const probe = document.createElement('i');
  probe.style.cssText = 'position:absolute;width:var(--panel-gap);height:var(--radius-panel);background:var(--ground);color:var(--surface);outline:1px solid var(--line)';
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const out = { gap: parseFloat(s.width), radius: parseFloat(s.height), ground: s.backgroundColor, surface: s.color, line: s.outlineColor };
  probe.remove();
  return out;
});
const open = (page, name) => load(page, SCREENS.find((s) => s.name === name));
const isPc = (page) => page.viewportSize().width >= PC;

/** ヘッダーは面と同じ色のままで、下にトップと同じ細い線が 1 本 */
function expectHeader(header, t) {
  expect(header.color).toBe(t.surface);
  expect(header.image).toBe('none');
  expect(header.borders).toEqual([0, 0, 1, 0]);
  expect(header.line).toBe(t.line);
  expect(header.radii).toEqual(SQUARE);
}

test('ヘッダーの下の線は、トップと編集画面で同じ太さ・同じ色', async ({ page }) => {
  const lines = [];
  for (const [name, header] of [['home', '.site-header'], ['photo-editing', '.app-header'], ['video-select', '.app-header']]) {
    await open(page, name);
    const { borders, line } = await look(page, header);
    lines.push({ borders, line });
  }
  expect(lines[0].borders).toEqual([0, 0, 1, 0]);
  expect(lines[1]).toEqual(lines[0]);
  expect(lines[2]).toEqual(lines[0]);
});

test('動画を選ぶ: 面の間だけが太い線になり、画面の端には線も丸みも無い', async ({ page }) => {
  await open(page, 'video-select');
  const t = await tokens(page);
  const width = page.viewportSize().width;
  const [header, vpage, head, stage, panel] = await looks(page, '.app-header', '.vpage', '.vpage-head', '.vstage', '.vpanel');
  expectHeader(header, t);
  expect(vpage.color).toBe(t.ground);
  expect(vpage.image).toBe('none');
  for (const face of [head, stage, panel]) {
    expect(face.color).toBe(t.surface);
    expect(face.borders).toEqual(NO_LINE);
  }
  // ヘッダーの線のすぐ下から面が始まる（線が二重にならない）
  expect(Math.min(head.top, stage.top)).toBeCloseTo(header.bottom, 0);

  if (isPc(page)) {
    expect(head.left - stage.right).toBeCloseTo(t.gap, 0);
    expect(panel.top - head.bottom).toBeCloseTo(t.gap, 0);
    expect([stage.left, head.right, panel.right].map(Math.round)).toEqual([0, width, width]);
    for (const face of [stage, panel]) expect(face.bottom).toBeCloseTo(page.viewportSize().height, 0);
    const r = t.radius;
    expect([stage.radii, head.radii, panel.radii]).toEqual([[0, r, 0, 0], [r, 0, 0, r], [r, 0, 0, 0]]);
  } else {
    expect(stage.top - head.bottom).toBeCloseTo(t.gap, 0);
    expect(panel.top - stage.bottom).toBeCloseTo(t.gap, 0);
    for (const face of [head, stage, panel]) {
      expect([face.left, face.right].map(Math.round)).toEqual([0, width]);
      expect(face.radii).toEqual(SQUARE);
    }
    // 一番下に余分な線が出ない
    expect(panel.bottom).toBeCloseTo(vpage.bottom, 0);
  }
});

test('切り抜き: フレームと操作のボタンの間に線が無く、「次へ」が画面に収まる', async ({ page }) => {
  await open(page, 'video-tap');
  const t = await tokens(page);
  const { width, height } = page.viewportSize();
  const [stage, panel, tools, next] = await looks(page, '.vstage', '.vpanel', '.vtools', '#next-btn');
  expect(tools.color).toBe(t.surface);
  expect(tools.borders).toEqual(NO_LINE);
  expect(tools.radii).toEqual(SQUARE);
  expect(next.right).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  if (isPc(page)) {
    expect(tools.top).toBeCloseTo(stage.bottom, 0);
    expect(tools.bottom).toBeCloseTo(panel.bottom, 0);
    return;
  }
  // スマホ: 帯は画面の下に付く。最後までスクロールすると、説明の面にすき間なく続き、最後の中身は帯とぼかしに隠れない
  expect(tools.bottom).toBeCloseTo(height, 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const [endPanel, endTools, last] = await looks(page, '.vpanel', '.vtools', '#reselect-btn-2');
  expect(endTools.top).toBeCloseTo(endPanel.bottom, 0);
  const fade = await page.locator('.vtools').evaluate((el) => parseFloat(getComputedStyle(el, '::before').height));
  expect(last.bottom).toBeLessThanOrEqual(endTools.top - fade + 0.5);
});

test('写真の編集: 一覧・写真・ボタンは 1 つの面。案内の帯は文字の幅だけで、真ん中にある', async ({ page }) => {
  await open(page, 'photo-editing');
  const t = await tokens(page);
  const width = page.viewportSize().width;
  const [header, strip, wrap, bar] = await looks(page, '.app-header', '.strip-wrap', '.edit-canvas-wrap', '.edit-bottom-bar');
  expectHeader(header, t);
  for (const part of [strip, wrap, bar]) {
    expect(part.color).toBe(t.surface);
    expect(part.borders).toEqual(NO_LINE);
    expect(part.radii).toEqual(SQUARE);
    expect([part.left, part.right].map(Math.round)).toEqual([0, width]);
  }
  expect(strip.top).toBeCloseTo(header.bottom, 0);
  expect(wrap.top).toBeCloseTo(strip.bottom, 0);
  expect(bar.top).toBeCloseTo(wrap.bottom, 0);

  await page.locator('#edit-status').evaluate((el) => { el.textContent = '残したいところをタップしてください'; });
  const pill = await look(page, '#edit-status');
  expect(pill.right - pill.left).toBeLessThan(300);
  expect((pill.left + pill.right) / 2).toBeCloseTo(width / 2, 0);
});
