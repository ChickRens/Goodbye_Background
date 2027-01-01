/**
 * app.html のエントリーポイント。
 *
 * やることは配線だけ: store（状態）を1つ作り、strip（上部の画像一覧）と
 * editor（下の編集キャンバス）に渡す。strip で画像が選ばれたら editor.open を呼ぶ、という一方向の流れ。
 * 起動時に、リロード前の写真をブラウザ内の保存(js/persist.js)から復元し、
 * ホーム画面で選ばれた写真があれば strip に流し込む。各モジュールの詳細は frontend/README.md を参照。
 *
 * ?try=1（トップの「お試し画像で始める」）で開いたら、お試しの写真（assets/try-pottery.jpg）を
 * 読み込んで自分で選んだ写真と同じ流れでアップロードし、すぐ切り抜きを試せるようにする。
 * お試しの写真が開いた・保存された・自分の写真が選ばれたことは js/try-usage.js で記録する。
 */
import { createStore } from './store.js?v=1.14.0';
import { initStrip } from './strip.js?v=1.14.0';
import { initEditor } from './editor.js?v=1.14.0';
import { createOriginalSender } from './photo-upload.js?v=1.14.0';
import { takeFiles } from './handoff.js?v=1.14.0';
import { showToast } from './toast.js?v=1.14.0';
import { loadSaved, startAutoSave, isLikelyExpired } from './persist.js?v=1.14.0';
import { trackVisit } from './visit.js?v=1.14.0';
import { mountKiwi } from './kiwi.js?v=1.14.0';
import { trackTry } from './try-usage.js?v=1.14.0';

const TRY_IMAGE_URL = 'assets/try-pottery.jpg';
const TRY_IMAGE_NAME = 'お試し-花びん.jpg';

// 流入元（utm 付きの URL）の記録。下の処理が URL を書き換える前に呼ぶ
trackVisit();

// ?try=1 は trackVisit が URL を整えた後で読む。読んだら消す（リロードで二重に入れない）
const params = new URLSearchParams(location.search);
const startWithTry = params.get('try') === '1';

const store = createStore();

// 写真が無い間、選択エリアで立って待つキーウィ（エリアが隠れている間は kiwi.js が止める）
mountKiwi(document.getElementById('dropzone-kiwi'), { pose: 'stand' });

// 縮小版で編集を始めた写真の、元のファイルを裏で送るもの
const originals = createOriginalSender({
  store,
  onRejected: (localId, err) => {
    const session = store.getSession(localId);
    const name = session && session.file ? session.file.name : '写真';
    showToast({ type: 'danger', message: `${name} は元の解像度で保存できません: ${err.message}`, code: err.code });
  },
});

const editor = initEditor({
  store,
  originals,
  onOpened: showTryHint,
  onSaved: ({ sample }) => { if (sample) trackTry('try_save'); },
  elements: {
    canvasEl: document.getElementById('edit-canvas'),
    modeButtons: [document.getElementById('mode-keep'), document.getElementById('mode-remove')],
    undoBtn: document.getElementById('undo-btn'),
    redoBtn: document.getElementById('redo-btn'),
    saveBtn: document.getElementById('save-btn'),
    saveBgEl: document.getElementById('save-bg'),
    statusEl: document.getElementById('edit-status'),
    emptyHintEl: document.getElementById('empty-hint'),
    editorSectionEl: document.getElementById('editor'),
  },
});

const strip = initStrip({
  store,
  originals,
  dropzoneEl: document.getElementById('dropzone'),
  stripWrapEl: document.getElementById('strip-wrap'),
  stripEl: document.getElementById('strip'),
  addBtnEl: document.getElementById('strip-add'),
  fileInputEl: document.getElementById('file-input'),
  prevBtnEl: document.getElementById('strip-prev'),
  nextBtnEl: document.getElementById('strip-next'),
  clearSavedBtnEl: document.getElementById('strip-clear-saved'),
  onSelect: (localId) => editor.open(localId),
  onClear: () => editor.close(),
  onUploaded: ({ sample }) => trackTry(sample ? 'try_upload' : 'own_upload'),
});

// 編集画面がまだ無い間に、その場所に出す文。送っている間は「送っている」と出す（元の文のままだと、始まっていないように見える）
const emptyHintEl = document.getElementById('empty-hint');
const EMPTY_HINT = emptyHintEl.textContent;
let loadingTryPhoto = false; // お試しの写真を取ってきている間（まだ一覧に入っていない）

function renderEmptyHint() {
  const uploading = [...store.getState().sessions.values()].some((s) => s.status === 'uploading');
  const text = loadingTryPhoto || uploading ? '写真をアップロードしています…' : EMPTY_HINT;
  if (emptyHintEl.textContent !== text) emptyHintEl.textContent = text;
}
store.subscribe(renderEmptyHint);

// お試しの写真が開いたら、どこを押せばよいかを 1 回だけ伝える
let tryHintPending = false;

start();

async function start() {
  // 1. リロード前の写真を復元する（サーバー側で期限切れのものは、開いたときに送り直す）
  const { records, activeLocalId } = await loadSaved();
  for (const rec of records) {
    const expired =
      !rec.sessionId || rec.status === 'uploading' || rec.status === 'expired' || isLikelyExpired(rec.touchedAt);
    store.createSession(rec.localId, {
      file: rec.file,
      thumbUrl: URL.createObjectURL(rec.file),
      sessionId: rec.sessionId,
      imageId: rec.imageId,
      points: rec.points || [],
      redoStack: rec.redoStack || [],
      touchedAt: rec.touchedAt,
      createdAt: rec.createdAt,
      originalPending: Boolean(rec.originalPending),
      sample: Boolean(rec.sample),
      status: expired ? 'expired' : rec.status,
    });
    if (rec.originalPending && !expired) originals.send(rec.localId);
  }
  // 復元が終わってから保存を始める（復元途中の状態を書き戻さない）
  startAutoSave(store);

  // 2. ホーム画面で選ばれた写真があれば、そのままアップロードを始める（js/handoff.js）。
  //    その場合は新しい写真が自動で開くので、前回開いていた写真は開かない
  const files = await takeFiles();
  if (files.length > 0) {
    strip.handleFiles(files);
  } else if (startWithTry) {
    await startTry();
  } else if (activeLocalId) {
    strip.select(activeLocalId);
  }
}

/**
 * 写真が開いてタップできるようになったときに editor が呼ぶ。お試しの写真なら案内を出す。
 * お試しより先に別の写真が開いたら（自分で選んだ・お試しの送信が失敗した）、もう案内は出さない。
 */
function showTryHint(session) {
  if (!tryHintPending) return;
  tryHintPending = false;
  if (session.sample) showToast({ type: 'info', message: 'お試し写真です。真ん中の花びんをタップしてみましょう' });
}

/** トップの「お試し画像で始める」から来たとき: お試しの写真をアップロードして開く（案内は開いてから。showTryHint） */
async function startTry() {
  loadingTryPhoto = true;
  renderEmptyHint();
  try {
    const res = await fetch(TRY_IMAGE_URL);
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    tryHintPending = true;
    strip.handleFiles([new File([blob], TRY_IMAGE_NAME, { type: blob.type || 'image/jpeg' })], { sample: true });
  } catch {
    showToast({ type: 'warning', message: 'お試しの写真を読み込めませんでした。写真を選んで始めてください。' });
  } finally {
    loadingTryPhoto = false;
    renderEmptyHint();
  }
}

if (startWithTry) {
  params.delete('try');
  const rest = params.toString();
  history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
}

// ホーム画面からの受け渡しに失敗した場合は、ここで選び直してもらう
if (params.get('handoff') === 'failed') {
  showToast({
    type: 'warning',
    message: 'ホーム画面で選んだ写真を受け取れませんでした。ここでもう一度選んでください。',
  });
  history.replaceState(null, '', location.pathname);
}
