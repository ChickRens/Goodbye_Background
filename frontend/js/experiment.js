/**
 * A/B テスト。来た人を A（今のまま）と B（変えたもの）に分け、出来事を POST /track-experiment で記録する。
 *
 * - 振り分けは client-id（js/client-id.js。ブラウザごとに 1 つ、消えずに残る）とテスト名から計算する。
 *   同じブラウザはいつも同じ側になり、保存するものは増えない。サーバー側でも同じ計算で確かめられる（variantFor）。
 * - 記録はサーバーの experiment_events テーブル（src/analytics/experiment_tracking/）。結果の出し方は docs/ab-tests.md、
 *   集計は scripts/experiment_report_{postgres,sqlite}.sql。
 * - 見た目の確認用に、URL に ?ab=a / ?ab=b を付けるとそのタブだけその側を見せ、何も記録しない（?ab=off で戻す）。
 *   本番の計測に混ざらないよう、確認の操作は記録しない。
 *
 * 今のテスト（TRY_BUTTON）: トップに「お試し画像で始める」ボタンを出す（B だけ）。
 * 指標は「トップを開いた人のうち、自分の写真をアップロードした人の割合」。出来事は次の 4 つ:
 *   exposure   … トップ（index.html）を開いた（A も B も。js/home.js）
 *   try_click  … お試しボタンを押した（B だけ。js/home.js）
 *   try_upload … お試し画像のアップロードが成功した（B だけ。js/strip.js）
 *   own_upload … 自分の写真のアップロードが成功した（A も B も、1 枚ごと。js/strip.js）
 * テストを終えたら ENABLED を false にし、勝った側の見た目をそのまま残す（docs/ab-tests.md「終わり方」）。
 */
import { getClientId } from './client-id.js?v=1.10.0';
import { postExperimentEvent } from './api.js?v=1.10.0';

export const TRY_BUTTON = {
  name: 'try-button',
  enabled: true,
};

const PREVIEW_KEY = 'goodbye-background:ab-preview';

/**
 * テスト名と client-id から A / B を決める（FNV-1a 32bit → murmur3 の仕上げで混ぜて、最上位 1 bit）。
 * client-id はランダムな UUID なので、半々に分かれる（js/experiment_selftest.mjs で確かめている）。
 * 混ぜずに FNV-1a の下位 1 bit を使うと、それは「全文字の下位 1 bit の XOR」にすぎず、テスト名を変えても
 * 同じ人たちが必ず同じ側（か必ず反対の側）になる。前のテストの分け方が次のテストに持ち越されないよう混ぜる。
 */
export function variantFor(experimentName, clientId) {
  let hash = 0x811c9dc5;
  const text = `${experimentName}:${clientId}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 31 ? 'b' : 'a';
}

/** 確認用に固定された側（'a' / 'b'）。無ければ null。?ab= はここで読んで URL から消す */
function previewVariant() {
  try {
    const params = new URLSearchParams(location.search);
    const forced = params.get('ab');
    if (forced !== null) {
      if (forced === 'a' || forced === 'b') sessionStorage.setItem(PREVIEW_KEY, forced);
      else sessionStorage.removeItem(PREVIEW_KEY);
      params.delete('ab');
      const rest = params.toString();
      history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
    }
    const stored = sessionStorage.getItem(PREVIEW_KEY);
    return stored === 'a' || stored === 'b' ? stored : null;
  } catch {
    return null; // sessionStorage が使えない環境では確認用の固定は効かない（普通に振り分ける）
  }
}

/**
 * このブラウザがテストのどちら側か。テストが止まっていれば常に 'a'（今のまま）で、何も記録しない。
 * 戻り値の track(event) で出来事を記録する（確認用に固定しているときは記録しない）。
 */
export function joinExperiment(experiment) {
  if (!experiment.enabled) return { variant: 'a', track: () => {} };
  const preview = previewVariant();
  if (preview) return { variant: preview, track: () => {} };
  const variant = variantFor(experiment.name, getClientId());
  return {
    variant,
    track: (event) => postExperimentEvent({ experiment: experiment.name, variant, event }),
  };
}
