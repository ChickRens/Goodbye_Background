// 数値で見る表示崩れ: 横はみ出し・文字の上の重なり・ボタンの文字の折り返し・操作したときのずれ・読み込み中のずれ（CLS）。
// 基準画像は要らない（今の画面だけで判定する）。レイアウトは明暗で変わらないので light だけで調べる。
import { test, expect } from '@playwright/test';
import { SCREENS, IGNORE } from './screens.mjs';
import { load, settle } from './page.mjs';
import { overflow, occlusion, wrap, rects, moved, describeSource } from './checks.mjs';

const helpers = describeSource();
// 読み込み中のずれの許容（Google の Core Web Vitals で「良い」の上限）
const CLS_LIMIT = 0.1;

function list(items, fmt) {
  return items.slice(0, 8).map((x) => '  - ' + fmt(x)).join('\n') + (items.length > 8 ? `\n  …ほか ${items.length - 8} 件` : '');
}

async function staticChecks(page, label) {
  const ov = await page.evaluate(overflow, { ignore: IGNORE.overflow, helpers });
  const oc = await page.evaluate(occlusion, { ignore: IGNORE.occlusion, helpers });
  const wr = await page.evaluate(wrap, { selector: IGNORE.wrapSelector, ignore: IGNORE.wrap, helpers });
  await test.info().attach(`${label}.json`, { body: JSON.stringify({ overflow: ov, occlusion: oc, wrap: wr }, null, 2), contentType: 'application/json' });

  expect.soft(ov.pageScroll, `${label}: ページが横に ${ov.pageScroll}px スクロールできる`).toBeLessThanOrEqual(0);
  expect.soft(ov.found, `${label}: 画面の外にはみ出している要素\n${list(ov.found, (x) => `${x.element} が ${x.overPx}px はみ出し`)}`).toEqual([]);
  expect.soft(oc, `${label}: 文字の上に別の要素がかぶっている\n${list(oc, (x) => `${x.text} の上に ${x.coveredBy}（y=${x.at.y}）`)}`).toEqual([]);
  expect.soft(wr, `${label}: ボタンの文字が折れている\n${list(wr, (x) => `${x.button} が ${x.lines} 行（幅 ${x.width}px）`)}`).toEqual([]);
}

for (const screen of SCREENS) {
  test(`崩れ: ${screen.name}`, async ({ page }, info) => {
    test.skip(info.project.use.colorScheme === 'dark', 'レイアウトは light だけで調べる');
    await load(page, screen);

    const cls = await page.evaluate(() => window.__vtCls);
    expect.soft(cls, `${screen.name}: 読み込み中のずれ（CLS）が ${cls.toFixed(3)}`).toBeLessThanOrEqual(CLS_LIMIT);

    await staticChecks(page, screen.open ? `${screen.name}（操作前）` : screen.name);

    if (screen.open) {
      const before = await page.evaluate(rects);
      await screen.open(page);
      await settle(page);
      const mv = await page.evaluate(moved, { before, scope: screen.scope, ignore: IGNORE.moved, helpers });
      await test.info().attach(`${screen.name}-moved.json`, { body: JSON.stringify(mv, null, 2), contentType: 'application/json' });
      expect.soft(mv, `${screen.name}: 操作したら外の要素が動いた\n${list(mv, (x) => `${x.element} が 横${x.dx}px・縦${x.dy}px`)}`).toEqual([]);
      await staticChecks(page, `${screen.name}（操作後）`);
    }
  });
}
