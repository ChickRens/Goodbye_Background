/**
 * ページが受け取ったファイルを、利用者の端末に保存する。写真の保存（js/editor.js）と
 * 動画のダウンロード（js/video/page.js）の両方が使う。
 */

/** 保存し終えたときのトーストの文。写真と動画で言い回しを変えない（オーナー判断 2027-01-01） */
export const DOWNLOAD_DONE_MESSAGE = 'ダウンロードが完了しました';

// 保存が始まる前に URL を消すと、ブラウザによっては失敗する。iPhone は「ダウンロードしますか？」に答えてから
// 読み始めるので、答えるまでの間も残しておく
const REVOKE_AFTER_MS = 60_000;

export function saveFile(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
