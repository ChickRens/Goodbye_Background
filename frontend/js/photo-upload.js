import { uploadImage, uploadOriginalImage } from './api.js?v=1.14.0';

/**
 * 写真のアップロード。大きな写真は、ブラウザで縮小した画像を先に送ってすぐタップできるようにし、
 * 元の写真は編集の裏で送る。
 *
 * なぜ 2 回に分けるか:
 * - タップできるようになるまでに要るのは、SAM2 の入力（1024x1024）と表示用のプレビュー（長辺 600px）だけ。
 *   元の写真（スマホで 3〜8MB）が要るのは保存のときで、それまで数秒〜数十秒ある。
 * - 保存する画像は、これまでどおり元の写真の解像度で作る（サーバーの /save が元の写真を使う）。
 *
 * 流れ:
 *   uploadPhoto(file) … /upload?reduced=true で縮小版を送る。session.originalPending = true
 *   sender.send(id)   … /upload-original で元の写真を裏で送る（1 枚ずつ）。送れたら originalPending = false
 *   sender.ensure(id) … 保存の直前に呼ぶ。まだなら送り終わるのを待つ（失敗していたら送り直す）
 *
 * 次の写真は今までどおり最初から元のファイルを送る（reducedSize が null）:
 * - 画素数やファイルが小さい写真（2 回に分けても速くならない）
 * - サーバーが断る写真（10MB 超・8000px 超・読めない形式）。縮小版だけ通ってしまうと、
 *   編集した後で保存できないと分かることになるので、最初に断られるようにする
 * - 透明な部分がある画像（JPEG にすると透明な部分の色が変わる）
 */

/** 縮小版の長辺。SAM2 の入力は 1024x1024 なので、縦横比 2:1 までは短い辺も 1024 以上になる */
const REDUCED_LONG_SIDE = 2048;
const REDUCED_QUALITY = 0.9;
/** これより小さいファイルは 2 回に分けない */
const MIN_BYTES_TO_REDUCE = 1024 * 1024;
/** サーバーの上限（src/presentation/router.rs の 10MB から multipart の分を引いた値、ImageSize の 8000px） */
const SERVER_MAX_BYTES = 10 * 1024 * 1024 - 4096;
const SERVER_MAX_SIDE = 8000;
/** サーバーもブラウザも確実に読める形式だけを縮小する */
const REDUCIBLE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** 縮小版の大きさ。縮小せずに元のファイルを送る写真なら null */
export function reducedSize({ type, size }, width, height) {
  const longSide = Math.max(width, height);
  if (!REDUCIBLE_TYPES.includes(type)) return null;
  if (size < MIN_BYTES_TO_REDUCE || size > SERVER_MAX_BYTES) return null;
  if (longSide <= REDUCED_LONG_SIDE || longSide > SERVER_MAX_SIDE) return null;
  const scale = REDUCED_LONG_SIDE / longSide;
  const reduced = { width: Math.round(width * scale), height: Math.round(height * scale) };
  return Math.min(reduced.width, reduced.height) < 2 ? null : reduced;
}

/**
 * 写真を送り、編集を始められる状態にする。
 * @returns {Promise<{ sessionId: string, imageId: string, originalPending: boolean }>}
 */
export async function uploadPhoto(file) {
  const reduced = await reduce(file);
  const { sessionId, imageId } = await uploadImage(reduced || file, { reduced: Boolean(reduced) });
  return { sessionId, imageId, originalPending: Boolean(reduced) };
}

/** 縮小した JPEG を作る。縮小しない写真・ブラウザが読めない写真なら null */
async function reduce(file) {
  // 大きさを調べるだけでもデコードが要るので、明らかに縮小しないファイルは先に外す
  if (!REDUCIBLE_TYPES.includes(file.type) || file.size < MIN_BYTES_TO_REDUCE || file.size > SERVER_MAX_BYTES) {
    return null;
  }
  const url = URL.createObjectURL(file);
  try {
    // <img> は写真の向き（EXIF）を反映した大きさと絵を返す。サーバーも同じ向きにするので縦横が一致する
    const img = new Image();
    img.src = url;
    await img.decode();
    const size = reducedSize(file, img.naturalWidth, img.naturalHeight);
    if (!size) return null;

    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, size.width, size.height);
    if (file.type !== 'image/jpeg' && hasTransparency(ctx, size)) return null;
    return await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', REDUCED_QUALITY); });
  } catch {
    return null; // 縮小できなくても、元のファイルを送れば今までどおり使える
  } finally {
    URL.revokeObjectURL(url);
  }
}

function hasTransparency(ctx, { width, height }) {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return true;
  }
  return false;
}

/**
 * 元の写真を裏で送るもの。
 * onRejected(localId, err): サーバーが受け付けなかった（送り直しても直らない）とき。通信の失敗では呼ばない
 */
export function createOriginalSender({ store, onRejected = () => {}, upload = uploadOriginalImage }) {
  const queue = []; // 順番待ちの localId
  const sending = new Map(); // sessionId -> 送信の Promise（二重に送らないため）
  let pumping = false;

  function transfer(localId) {
    const session = store.getSession(localId);
    if (!session || !session.originalPending) return Promise.resolve();
    const { sessionId, file } = session;
    if (!sending.has(sessionId)) {
      const promise = upload(sessionId, file)
        .then(() => {
          // 送っている間に期限切れで送り直されていたら、新しいセッションの分はまだ送れていない
          const latest = store.getSession(localId);
          if (latest && latest.sessionId === sessionId) store.updateSession(localId, { originalPending: false });
        })
        .finally(() => sending.delete(sessionId));
      sending.set(sessionId, promise);
    }
    return sending.get(sessionId);
  }

  // 編集中のタップの通信を遅くしないよう、裏では 1 枚ずつ送る
  async function pump() {
    if (pumping) return;
    pumping = true;
    while (queue.length > 0) {
      const localId = queue.shift();
      try {
        await transfer(localId);
      } catch (err) {
        // 通信の失敗は保存のときに送り直す。404（期限切れ）は次の操作で写真ごと送り直される
        if (err.status >= 400 && err.status < 500 && err.status !== 404) onRejected(localId, err);
      }
    }
    pumping = false;
  }

  return {
    /** 裏で送る（待たない） */
    send(localId) {
      queue.push(localId);
      pump();
    },
    /** 送り終わるまで待つ。順番待ちは飛ばす。送れなければ例外 */
    ensure: (localId) => transfer(localId),
  };
}
