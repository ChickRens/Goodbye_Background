/**
 * お試し画像がどのくらい使われたかの記録。POST /track-experiment → experiment_events テーブル。
 * 出来事は次の 5 つ（集計は scripts/try_usage_postgres.sql、読み方は docs/ab-tests.md「お試し画像の使われ方」）:
 *   exposure   … トップ（index.html）を開いた = ボタンを見られた人（js/home.js）
 *   try_click  … お試しボタンを押した（js/home.js）
 *   try_upload … お試しの写真が開いた（アップロードが成功した。js/strip.js → js/app.js）
 *   try_save   … お試しの写真を保存した（1 回ごと。js/editor.js → js/app.js）
 *   own_upload … 自分の写真を選んだ（アップロードが成功した。1 枚ごと。js/strip.js → js/app.js）
 *
 * 名前は、終わった A/B テスト（お試し画像ボタン）の時のまま続けている。ボタンはいつも出しているので、側は必ず b。
 */
import { postExperimentEvent } from './api.js?v=1.16.0';

export function trackTry(event) {
  postExperimentEvent({ experiment: 'try-button', variant: 'b', event });
}
