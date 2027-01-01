// PC（幅 900px 以上）の編集画面は、直線ではなく、角の丸い面とすき間で分ける。
// - 面のふちに直線（border）を引かない。角は丸い
// - ヘッダーは面と同じ色（暗い地の色にしない）
// - 編集する所（写真・フレーム）と、編集のボタンは 1 つの面にして、間を空けない
// スマホ（900px 未満）は今までどおり線で分ける
import { test, expect } from '@playwright/test';
import { SCREENS } from './screens.mjs';
import { load } from './page.mjs';

const PC = 900;
const SIDES = ['Top', 'Right', 'Bottom', 'Left'];

/** 見えている面の、位置・線の太さ・角の丸み・色 */
const look = (page, selector) => page.locator(selector).evaluate((el, sides) => {
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    left: r.left, right: r.right, top: r.top, bottom: r.bottom,
    borders: sides.map((side) => parseFloat(s[`border${side}Width`])),
    radii: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(parseFloat),
    color: s.backgroundColor,
  };
}, SIDES);

const NO_LINE = [0, 0, 0, 0];
const gapOf = (page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--panel-gap')));
const open = (page, name) => load(page, SCREENS.find((s) => s.name === name));

test.describe('PC の区切り', () => {
  test.beforeEach(({ page }) => {
    test.skip(page.viewportSize().width < PC, 'PC の幅だけ');
  });

  test('動画を選ぶ: ヘッダー・ステージ・手順・説明が、線ではなくすき間で分かれる', async ({ page }) => {
    await open(page, 'video-select');
    const gap = await gapOf(page);
    const [header, stage, head, panel] = await Promise.all(['.app-header', '.vstage', '.vpage-head', '.vpanel'].map((s) => look(page, s)));
    for (const face of [header, stage, head, panel]) {
      expect(face.borders).toEqual(NO_LINE);
      expect(face.color).toBe(header.color);
    }
    for (const face of [stage, head, panel]) expect(Math.min(...face.radii)).toBeGreaterThan(0);
    expect(stage.top - header.bottom).toBeCloseTo(gap, 0);
    expect(head.left - stage.right).toBeCloseTo(gap, 0);
    expect(panel.top - head.bottom).toBeCloseTo(gap, 0);
    // 左右の面の下がそろい、画面の中に収まる
    expect(stage.bottom).toBeCloseTo(panel.bottom, 0);
    expect(panel.bottom).toBeCloseTo(page.viewportSize().height - gap, 0);
  });

  test('切り抜き: フレームと操作のボタンは 1 つの面', async ({ page }) => {
    await open(page, 'video-tap');
    const [stage, tools, panel] = await Promise.all(['.vstage', '.vtools', '.vpanel'].map((s) => look(page, s)));
    expect(tools.top).toBeCloseTo(stage.bottom, 0);
    expect(tools.color).toBe(stage.color);
    expect([...stage.borders, ...tools.borders]).toEqual([...NO_LINE, ...NO_LINE]);
    expect(stage.radii.slice(2)).toEqual([0, 0]); // 継ぎ目の角は丸くしない
    expect(tools.radii.slice(0, 2)).toEqual([0, 0]);
    expect(tools.bottom).toBeCloseTo(panel.bottom, 0);
  });

  test('写真の編集: 写真と操作のボタンは 1 つの面。写真の一覧とはすき間で分かれる', async ({ page }) => {
    await open(page, 'photo-editing');
    const gap = await gapOf(page);
    const [header, strip, editor, wrap, bar] = await Promise.all(['.app-header', '.strip-wrap', '.editor', '.edit-canvas-wrap', '.edit-bottom-bar'].map((s) => look(page, s)));
    for (const part of [header, strip, editor, wrap, bar]) expect(part.borders).toEqual(NO_LINE);
    expect(strip.top - header.bottom).toBeCloseTo(gap, 0);
    expect(editor.top - strip.bottom).toBeCloseTo(gap, 0);
    expect(bar.top).toBeCloseTo(wrap.bottom, 0);
    expect(editor.color).toBe(header.color);
    expect(editor.bottom).toBeCloseTo(page.viewportSize().height - gap, 0);
  });
});

test('スマホは今までどおり線で分け、面を離さない', async ({ page }) => {
  test.skip(page.viewportSize().width >= PC, 'スマホの幅だけ');
  await open(page, 'video-select');
  const [header, head, stage] = await Promise.all(['.app-header', '.vpage-head', '.vstage'].map((s) => look(page, s)));
  expect(header.borders[2]).toBe(1);
  expect(stage.borders[0]).toBe(1);
  expect(head.top).toBeCloseTo(header.bottom, 0);
  expect(stage.top).toBeCloseTo(head.bottom, 0);
});
