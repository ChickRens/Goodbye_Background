// js/photo-upload.js の確かめ（ブラウザ不要）。実行: node frontend/js/photo-upload_selftest.mjs
// 1. 縮小版を先に送る写真と、今までどおりそのまま送る写真の見分け
// 2. 元の写真の送信: 1 枚ずつ、保存する写真を先に、失敗したら保存のときにやり直す、二重に送らない
import { reducedSize, createOriginalSender } from './photo-upload.js';

let failed = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'OK ' : 'NG '} ${label}`);
  if (!ok) failed += 1;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const MB = 1024 * 1024;
const photo = (width, height, size, type = 'image/jpeg') => reducedSize({ type, size }, width, height);
check(same(photo(4000, 3000, 4 * MB), { width: 2048, height: 1536 }), '12MP の写真は長辺 2048 に縮小する');
check(same(photo(3024, 4032, 4 * MB), { width: 1536, height: 2048 }), '縦長も長辺で合わせる');
check(photo(1600, 1200, 4 * MB) === null, '小さい画像はそのまま送る');
check(photo(4000, 3000, 0.5 * MB) === null, '軽いファイルはそのまま送る');
check(photo(4000, 3000, 11 * MB) === null, '10MB を超える写真はそのまま送る（すぐ断られるように）');
check(photo(9000, 3000, 4 * MB) === null, '8000px を超える写真はそのまま送る（すぐ断られるように）');
check(photo(4000, 3000, 4 * MB, 'image/heic') === null, 'サーバーが読めない形式はそのまま送る（すぐ断られるように）');
check(photo(8000, 3, 4 * MB) === null, '細長すぎて縮小できない画像はそのまま送る');

/** store の代わりと、送信の順番・同時に送っている数を記録する偽の送信 */
function setup({ fail = () => null } = {}) {
  const sessions = new Map();
  const log = [];
  let running = 0;
  let maxRunning = 0;
  const store = {
    getSession: (id) => sessions.get(id),
    updateSession: (id, patch) => { if (sessions.has(id)) Object.assign(sessions.get(id), patch); },
  };
  const rejected = [];
  const sender = createOriginalSender({
    store,
    onRejected: (id) => rejected.push(id),
    upload: async (sessionId) => {
      log.push(sessionId);
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      running -= 1;
      const error = fail(sessionId, log);
      if (error) throw error;
    },
  });
  const add = (id) => sessions.set(id, { sessionId: `s-${id}`, file: {}, originalPending: true });
  return { sessions, log, sender, add, rejected, maxRunning: () => maxRunning };
}
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

{
  const t = setup();
  for (const id of ['a', 'b', 'c']) { t.add(id); t.sender.send(id); }
  await wait(60);
  check(same(t.log, ['s-a', 's-b', 's-c']) && t.maxRunning() === 1, '裏では 1 枚ずつ順番に送る');
  check([...t.sessions.values()].every((s) => !s.originalPending), '送り終わったら印を消す');
}
{
  const t = setup();
  for (const id of ['a', 'b', 'c']) { t.add(id); t.sender.send(id); }
  await t.sender.ensure('c');
  check(same(t.log.slice(0, 2), ['s-a', 's-c']), '保存する写真は順番を待たずに送る');
  await wait(60);
  check(t.log.filter((s) => s === 's-c').length === 1, '先に送った写真を後でもう一度送らない');
}
{
  const t = setup();
  t.add('a');
  t.sender.send('a');
  await Promise.all([t.sender.ensure('a'), t.sender.ensure('a')]);
  check(same(t.log, ['s-a']), '送っている途中なら、それが終わるのを待つだけ');
  await t.sender.ensure('a');
  check(same(t.log, ['s-a']), '送り終わっていれば何もしない');
}
{
  let times = 0;
  const t = setup({ fail: () => { times += 1; return times === 1 ? Object.assign(new Error('切断'), { status: 0 }) : null; } });
  t.add('a');
  t.sender.send('a');
  await wait(20);
  check(t.sessions.get('a').originalPending && t.rejected.length === 0, '通信の失敗は裏では知らせず、印を残す');
  await t.sender.ensure('a');
  check(!t.sessions.get('a').originalPending && t.log.length === 2, '保存のときに送り直す');
}
{
  const t = setup({ fail: () => Object.assign(new Error('読めない'), { status: 400 }) });
  t.add('a');
  t.sender.send('a');
  await wait(20);
  check(same(t.rejected, ['a']), 'サーバーが受け付けない写真は、すぐに知らせる');
  let thrown = null;
  await t.sender.ensure('a').catch((err) => { thrown = err; });
  check(thrown !== null, '保存のときはエラーになる（小さい画像を黙って保存しない）');
}
{
  const t = setup();
  t.add('a');
  t.sender.send('a');
  t.sessions.get('a').sessionId = 's-new'; // 送っている間に期限切れで送り直された
  await wait(20);
  check(t.sessions.get('a').originalPending, '前のセッションに送れても、新しいセッションの印は消さない');
  t.sender.send('gone'); // 消された写真
  await wait(20);
  check(same(t.log, ['s-a']), '一覧から消えた写真は送らない');
}

process.exit(failed ? 1 : 0);
