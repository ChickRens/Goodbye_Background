/**
 * できあがった動画を、R2 の署名付き URL からページの中に受け取る。
 *
 * リンクを開くだけだと、ダウンロードが終わったことがページからは分からない。終わってからトーストを出すために、
 * いったん全部受け取ってから保存する（js/save-file.js）。10 秒までの動画なので、スマホのメモリにも収まる。
 */

/**
 * 全部届いたら Blob を返す。途中で切れた・R2 が断ったときは例外（完了とは扱わない）。
 * onProgress には、届いた割合（0〜1）を渡す。
 *
 * cache: 'no-store' は外さないこと。同じ URL を <video> が先に読んでいて、その応答には CORS のヘッダーが無い。
 * キャッシュから使い回されると、R2 の設定が正しくても CORS で失敗する。
 */
export async function fetchVideo(url, onProgress) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('Content-Length'));
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total > 0) onProgress(Math.min(1, received / total));
  }
  return new Blob(chunks, { type: 'video/mp4' });
}

/**
 * 保存する名前。サーバーが署名付き URL の response-content-disposition に入れている（cutout-xxxxxxxx.mp4）。
 * 応答のヘッダーの方は、別オリジンなのでページからは読めない。
 */
export function videoFileName(url) {
  const disposition = new URL(url).searchParams.get('response-content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  return match ? match[1] : 'cutout.mp4';
}
