import { getClientId } from './client-id.js?v=1.16.3';

// 同一オリジンで配信する想定。別ホストの場合はここを書き換える。
// （別ホストにする場合、バックエンドは CORS で `client-id` ヘッダーを許可する
//   必要がある。Access-Control-Allow-Headers に client-id を含めること。）
const BASE_URL = '';

// サーバーが応答しないまま待たされ続けないよう、リクエストにはタイムアウトを付ける。
// アップロードと保存(フル画質生成)は重いので長め。
const DEFAULT_TIMEOUT_MS = 60_000;
const LONG_TIMEOUT_MS = 180_000;

/**
 * すべてのリクエストに付ける header を作る。
 * `client-id` はユーザー識別用のUUID（1ユーザー=1つ、リロードしても変わらない）。
 * 画像ごとのIDではない点に注意（js/client-id.js 参照）。
 */
function buildHeaders(extra = {}) {
  return { ...extra, 'client-id': getClientId() };
}

/**
 * HTTPステータスや通信失敗を、種別と画面に出す文言に変換する。
 *
 * バックエンドのエラーレスポンスは { code } だけで message を持たないため、
 * 文言はフロント側で持つ。対応は presentation/errors/app_error.rs の
 *   InvalidInput → 400 / Unauthorized → 401 / NotFound → 404 / Conflict → 409 /
 *   TooManyRequests → 429 / Internal → 500 / Unavailable → 503
 * に合わせている。413 はサーバー前段（Cloud Run 等）が返し得るもの。
 * Network / Timeout は fetch 自体が失敗した場合（HTTPステータスは無い）。
 */
const ERROR_MESSAGES = {
  BadRequest: '入力内容に問題があります。内容を確認してもう一度お試しください。',
  NotFound: '対象が見つかりません。時間が経って期限切れになった可能性があります。',
  Conflict: '処理が競合しました。少し待ってからもう一度お試しください。',
  PayloadTooLarge: '画像のサイズが大きすぎます。小さい画像でお試しください。',
  TooManyRequests: 'リクエストが多すぎます。少し待ってからもう一度お試しください。',
  Internal: 'サーバー内部でエラーが発生しました。時間をおいて再度お試しください。',
  Network: '通信に失敗しました。ネットワーク接続を確認してもう一度お試しください。',
  Timeout: 'サーバーからの応答がありませんでした。時間をおいて再度お試しください。',
  Unknown: 'サーバーからエラーが返されました。',
};

function describeStatus(status) {
  let kind;
  if (status === 400) kind = 'BadRequest';
  else if (status === 404) kind = 'NotFound';
  else if (status === 409) kind = 'Conflict';
  else if (status === 413) kind = 'PayloadTooLarge';
  else if (status === 429) kind = 'TooManyRequests';
  else if (status >= 500) kind = 'Internal';
  else kind = 'Unknown';
  return { kind, message: ERROR_MESSAGES[kind] };
}

function createError(kind, message, { code = null, status = 0 } = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  err.kind = kind;
  return err;
}

/**
 * fetch にタイムアウトと、通信失敗時の日本語エラーを付けたもの。
 * （タイマーはレスポンスヘッダーを受け取った時点で解除する。ボディの読み込みは対象外）
 */
async function request(path, options, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${BASE_URL}${path}`, { ...options, signal: controller.signal });
  } catch (cause) {
    const kind = cause && cause.name === 'AbortError' ? 'Timeout' : 'Network';
    console.error(`[API error] ${kind} (${path})`, cause);
    throw createError(kind, ERROR_MESSAGES[kind]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * エラーレスポンスのJSONボディから一意のエラーコード(code)を取り出し、
 * デバッグ用にコンソールへ出力してから例外を投げる。
 * 呼び出し側で code を使いたい場合は err.code から取得できる。
 */
async function throwApiError(res) {
  let code = null;
  try {
    const body = await res.json();
    if (body && body.code) code = body.code;
  } catch {
    /* JSONでないエラーレスポンスはHTTPステータスのみで扱う */
  }

  if (code) {
    console.error(`[API error] code=${code} (HTTP ${res.status})`);
  } else {
    console.error(`[API error] code不明 (HTTP ${res.status})`);
  }

  const { kind, message } = describeStatus(res.status);
  throw createError(kind, message, { code, status: res.status });
}

async function parseJsonOrThrow(res) {
  if (!res.ok) {
    await throwApiError(res);
  }
  return res.json();
}

function postJson(path, body, timeoutMs) {
  return request(
    path,
    {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

/**
 * POST /upload（縮小版なら /upload?reduced=true）
 * request : multipart/form-data, field "file"
 * response: { session_id: string, image_id: string }
 *
 * reduced: ブラウザで縮小した画像なら true。保存（/save）の前に、元の写真を
 * uploadOriginalImage で送る必要がある（js/photo-upload.js）。
 */
export async function uploadImage(file, { reduced = false } = {}) {
  const formData = new FormData();
  formData.append('file', file);

  const res = await request(
    reduced ? '/upload?reduced=true' : '/upload',
    {
      method: 'POST',
      // multipart の Content-Type は boundary 付きでブラウザが決めるので、ここでは指定しない
      headers: buildHeaders(),
      body: formData,
    },
    LONG_TIMEOUT_MS,
  );
  const data = await parseJsonOrThrow(res);
  return { sessionId: data.session_id, imageId: data.image_id };
}

/**
 * POST /upload-original?session_id=…
 * request : multipart/form-data, field "file"（縮小版を送った写真の、元のファイル）
 * response: 204（本文なし）
 *   - 400 FULL_IMAGE_MISMATCH: 縮小版と縦横比が違う / 409 FULL_IMAGE_NOT_EXPECTED: 縮小版で始めたセッションではない
 *   - 届く前に /save を呼ぶと 409 FULL_IMAGE_NOT_READY
 */
export async function uploadOriginalImage(sessionId, file) {
  const formData = new FormData();
  formData.append('file', file);
  const res = await request(
    `/upload-original?session_id=${encodeURIComponent(sessionId)}`,
    { method: 'POST', headers: buildHeaders(), body: formData },
    LONG_TIMEOUT_MS,
  );
  if (!res.ok) await throwApiError(res);
}

/**
 * POST /get-preview
 * request : { image_id }
 * response: image/webp バイナリ（バックエンドの get_preview/handler.rs に合わせる）
 *
 * image_id はスナップショットのポインタ。segment/undo/redo のたびに
 * 新しい image_id が発行されるので、常に「直前の変更系リクエストが
 * 返した最新の image_id」で呼び出すこと。
 *
 * 戻り値は Blob URL。使い終わったら URL.revokeObjectURL() で解放すること
 * （解放しないと操作のたびに画像がメモリに溜まる）。
 */
export async function getPreviewImage(imageId) {
  const res = await postJson('/get-preview', { image_id: imageId });
  if (!res.ok) {
    await throwApiError(res);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * POST /segment
 * request : { session_id, x, y, is_foreground: boolean }
 *   - x, y は整数（Rust側 u16 相当）。canvas上の座標計算は浮動小数点に
 *     なるため、送信前に必ず丸める。u16なので0未満・65535超も弾かれる点に注意。
 *   - is_foreground: true = 含める(positive), false = 除外する(negative)
 *   - 1回の呼び出しにつき1点だけ送る（累積したpoints配列は送らない。
 *     累積の管理はサーバー側がsession_idに紐づけて持っている前提）
 * response: { image_id: string }
 */
export async function segmentImage(sessionId, point) {
  const res = await postJson('/segment', {
    session_id: sessionId,
    x: Math.round(point.x),
    y: Math.round(point.y),
    is_foreground: point.label === 1,
  });
  const data = await parseJsonOrThrow(res);
  return { imageId: data.image_id };
}

/**
 * POST /undo
 * request : { session_id }
 * response: { image_id: string }
 */
export async function undoEdit(sessionId) {
  const res = await postJson('/undo', { session_id: sessionId });
  const data = await parseJsonOrThrow(res);
  return { imageId: data.image_id };
}

/**
 * POST /redo
 * request / response は /undo と同じ形。
 */
export async function redoEdit(sessionId) {
  const res = await postJson('/redo', { session_id: sessionId });
  const data = await parseJsonOrThrow(res);
  return { imageId: data.image_id };
}

/**
 * POST /save
 * request : { session_id, background: 'transparent' | 'white' }
 *   - transparent: 背景は透明のまま（WebP） / white: 背景を白で塗る（JPEG）。どちらも元の大きさ
 *   - background を送らなければ transparent（更新前から開いたままのページのため、サーバー側の既定）
 * response: { image_id: string }  … フル画質版として生成された画像のID
 *
 * この image_id は編集プレビュー用の image_id とは別物（フル画質・保存専用の実体）。
 * 実体の取得は POST /get-completed で行う。
 */
export async function saveImage(sessionId, background) {
  const res = await postJson('/save', { session_id: sessionId, background }, LONG_TIMEOUT_MS);
  const data = await parseJsonOrThrow(res);
  return { imageId: data.image_id };
}

/**
 * POST /get-completed
 * request : { image_id }
 * response: バイナリ（保存用フル画質画像。透明の背景は image/webp、白い背景は image/jpeg）
 *
 * image_id は /save のレスポンスで返ってきたものをそのまま渡す。
 * 本来は参照系なのでGETが自然だが、image_id をJSONボディで渡す要件が
 * あるためPOSTにしている。**GETリクエストにJSONボディを持たせることは
 * fetch APIの仕様上できない**（`TypeError: Request with GET/HEAD method
 * cannot have body` で落ちる）ため、ここはPOST一択。
 *
 * 戻り値の Blob は blob.type に実際の形式が入る。
 * ファイル拡張子はそれに合わせること（editor.js の triggerDownload）。
 */
export async function getCompletedImage(imageId) {
  const res = await postJson('/get-completed', { image_id: imageId }, LONG_TIMEOUT_MS);
  if (!res.ok) {
    await throwApiError(res);
  }
  return res.blob();
}
// ---------------------------------------------------------------------------
// 動画の切り抜き（video.html から使う）
// エラーは { code } の JSON。err.code の文言は js/video/messages.js が持つ。
// ---------------------------------------------------------------------------

/**
 * POST /video-jobs
 * request : { size_bytes, content_type, start_ms, end_ms }
 *   - content_type は "video/mp4" か "video/quicktime"。返ってくる upload_url の署名に含まれるので、
 *     PUT するときも同じ文字列を Content-Type に付けること（js/video/upload.js）
 * response: 201 { job_id, upload_url, remaining_today }
 *   - この時点では回数を消費しない（消費は /start のとき）
 */
export async function createVideoJob({ sizeBytes, contentType, startMs, endMs }) {
  const res = await postJson('/video-jobs', {
    size_bytes: sizeBytes,
    content_type: contentType,
    start_ms: startMs,
    end_ms: endMs,
  });
  const data = await parseJsonOrThrow(res);
  return { jobId: data.job_id, uploadUrl: data.upload_url, remainingToday: data.remaining_today };
}

/**
 * POST /video-jobs/{id}/start
 * request : { prompts: [{ time_ms, points: [{ x, y, label: "include" | "exclude" }] }], background: "green" | "blue" | "magenta" }
 *   - prompts: 点を打ったフレーム（1〜5 個、1 つ目は範囲の開始、時刻の昇順で重複なし、範囲の中。違反は 400 INVALID_PROMPTS）
 *   - x, y は動画フレームに対する 0〜1 の正規化座標（プレビュー画像の幅・高さで割ったもの）
 * response: 202 { phase: "queued" | "failed", failure_code, remaining_today }
 */
export async function startVideoJob(jobId, { prompts, background }) {
  const res = await postJson(`/video-jobs/${encodeURIComponent(jobId)}/start`, { prompts, background });
  const data = await parseJsonOrThrow(res);
  return { phase: data.phase, failureCode: data.failure_code, remainingToday: data.remaining_today };
}

/**
 * GET /video-jobs/{id}
 * response: 200 { phase, progress, failure_code, quota_refunded, download_url, remaining_today }
 *   - phase: created | queued | downloading | tracking | finishing | done | failed
 *   - progress は tracking のときだけ 0〜1。download_url は done のときだけ（10 分有効）
 *   - 404 はサーバーの再起動などでジョブが無い（err.status === 404）
 */
export async function getVideoJob(jobId) {
  const res = await request(`/video-jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    headers: buildHeaders(),
  });
  const data = await parseJsonOrThrow(res);
  return {
    phase: data.phase,
    progress: data.progress,
    failureCode: data.failure_code,
    quotaRefunded: data.quota_refunded,
    downloadUrl: data.download_url,
    remainingToday: data.remaining_today,
  };
}

/**
 * POST /video-jobs/{id}/preview-frame?time_ms=4300
 * request : multipart/form-data, field "file"（点を打つフレーム。PNG / JPEG、10MB 以下、長辺 2000px 以下）
 *   time_ms: そのフレームの時刻（元の動画のミリ秒、整数。範囲の中）。サーバーは 1 ジョブ 5 枚まで持ち、超えるとそのジョブの
 *   最も長く使われていない 1 枚を捨てる（そのフレームの /preview は 409 PREVIEW_FRAME_NOT_FOUND → 登録し直す）
 * response: 204（本文なし）。サーバーがフレームを 1 回だけエンコードしてジョブごとに持つ
 *   - 回数は消費しない。ジョブの持ち主だけ、送信（start）前だけ使える
 *   - 503 PREVIEW_BUSY: 同時に登録できる数（サーバー全体で 2）を超えた。少し待ってやり直す
 */
export async function setVideoPreviewFrame(jobId, frameBlob, timeMs) {
  const formData = new FormData();
  const name = frameBlob.type === 'image/jpeg' ? 'frame.jpg' : 'frame.png';
  formData.append('file', frameBlob, name);
  const res = await request(
    `/video-jobs/${encodeURIComponent(jobId)}/preview-frame?time_ms=${Math.round(timeMs)}`,
    { method: 'POST', headers: buildHeaders(), body: formData },
    LONG_TIMEOUT_MS,
  );
  if (!res.ok) await throwApiError(res);
}

/**
 * POST /video-jobs/{id}/preview
 * request : { time_ms, points: [{ x, y, label: "include" | "exclude" }] }（time_ms は preview-frame と同じ値。点は 1〜8 個、0〜1 の正規化座標）
 * response: 200 image/png（グレースケール 8bit の alpha マスク。255 = 残す。大きさは登録したフレームと同じ）
 *   - ヘッダー X-Object-Present: "false" なら対象が見つからない（このまま送ると subject_not_found で失敗する）
 *   - 409 PREVIEW_FRAME_NOT_FOUND: フレームが未登録か、サーバーが特徴量を捨てた。登録し直してやり直す
 * 戻り値: { maskBlob, objectPresent }
 */
export async function previewVideoMask(jobId, timeMs, points) {
  const res = await postJson(`/video-jobs/${encodeURIComponent(jobId)}/preview`, {
    time_ms: Math.round(timeMs),
    points,
  });
  if (!res.ok) await throwApiError(res);
  const objectPresent = res.headers.get('x-object-present') === 'true';
  const maskBlob = await res.blob();
  return { maskBlob, objectPresent };
}

/**
 * POST /track-visit（流入元の記録。js/visit.js から呼ぶ）
 * request : { utm_source, utm_medium, utm_campaign, utm_content, landing_path }（utm_* は無ければ null）
 * response: 204（本文が壊れていても・utm_source が無くても 204。記録されないだけ）
 *   - keepalive: 送った直後に別のページへ移っても届くようにする
 *   - 計測なので失敗しても例外は投げない（画面には何も出さない）
 */
export async function postVisit(body) {
  try {
    await request('/track-visit', {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      keepalive: true,
    });
  } catch {
    /* 計測の失敗は無視する（request がコンソールに出している） */
  }
}

/**
 * POST /track-experiment（お試し画像の使われ方と A/B テストの記録。js/try-usage.js・js/experiment.js から呼ぶ）
 * request : { experiment, variant: "a" | "b", event: "exposure" | "try_click" | "try_upload" | "try_save" | "own_upload" }
 *           + ヘッダー client-id（無いと記録されない。A/B は同じ人を追って数えるため）
 * response: 204（値がおかしくても 204。記録されないだけ）
 *   - postVisit と同じく keepalive を付け、失敗しても例外は投げない
 */
export async function postExperimentEvent(body) {
  try {
    await request('/track-experiment', {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      keepalive: true,
    });
  } catch {
    /* 計測の失敗は無視する（request がコンソールに出している） */
  }
}
