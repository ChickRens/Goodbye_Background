// js/experiment.js の振り分けの確かめ（ブラウザ不要）。実行: node frontend/js/experiment_selftest.mjs
// 1. 同じ client-id はいつも同じ側  2. ランダムな UUID 10 万個で A と B が半々（49〜51%）
//    3. テスト名が違えば振り分けも変わる（別のテストで同じ人たちが同じ側に偏らない）
import { randomUUID } from 'node:crypto';
import { variantFor } from './experiment.js';

let failed = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'OK ' : 'NG '} ${label}`);
  if (!ok) failed += 1;
};

const id = '11111111-2222-4333-8444-555555555555';
check(variantFor('try-button', id) === variantFor('try-button', id), '同じ client-id は同じ側');

const N = 100000;
let b = 0;
let sameAcross = 0;
for (let i = 0; i < N; i += 1) {
  const uuid = randomUUID();
  const v = variantFor('try-button', uuid);
  if (v === 'b') b += 1;
  if (v === variantFor('other-test', uuid)) sameAcross += 1;
}
const share = b / N;
check(share > 0.49 && share < 0.51, `B の割合 ${(share * 100).toFixed(2)}%（49〜51%）`);
const across = sameAcross / N;
check(across > 0.49 && across < 0.51, `別のテストと同じ側になる割合 ${(across * 100).toFixed(2)}%（偏りが無ければ約 50%）`);

process.exit(failed ? 1 : 0);
