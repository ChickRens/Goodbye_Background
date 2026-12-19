// 基準画像を作る: 比べたいブランチ（コミット）の frontend/ を一時的に取り出して撮り、.baseline/ に置く。
//
//   node baseline.mjs                 # いまのコミット（HEAD）。手元の未コミットの変更の「前」と比べたいとき
//   node baseline.mjs origin/master   # 公開中のブランチなど、別のブランチと比べたいとき
//
// そのあと `npx playwright test` で、今の作業ツリーの frontend/ と比べる。
// 基準画像を git に入れないのは、字の描き方がマシン（OS・ブラウザの版）ごとに少しずつ違い、
// 別のマシンで撮った基準と比べると全部の画面が「違う」と出てしまうから。同じマシンで毎回両方撮れば、違いは変更だけになる。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ref = process.argv[2] || 'HEAD';
const extra = process.argv.slice(3); // 例: --project=w320-light

const git = (...args) => execFileSync('git', args, { cwd: here, encoding: 'utf8' }).trim();
const top = git('rev-parse', '--show-toplevel');
const sha = git('rev-parse', '--verify', `${ref}^{commit}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-baseline-'));

console.log(`基準: ${ref} (${sha.slice(0, 7)}) の frontend/ を撮ります`);
try {
  // frontend/ だけを取り出す（worktree を作らないので、手元のブランチや未コミットの変更に触らない）
  const tar = spawnSync('git', ['archive', '--format=tar', sha, 'frontend'], { cwd: top, maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error(tar.stderr.toString());
  const untar = spawnSync('tar', ['-x', '-C', tmp], { input: tar.stdout });
  if (untar.status !== 0) throw new Error(untar.stderr.toString());

  fs.rmSync(path.join(here, '.baseline'), { recursive: true, force: true });
  const run = spawnSync('npx', ['playwright', 'test', 'visual.spec.mjs', '--update-snapshots', '--reporter=dot', ...extra], {
    cwd: here,
    stdio: 'inherit',
    env: { ...process.env, FRONTEND_DIR: path.join(tmp, 'frontend') },
  });
  fs.mkdirSync(path.join(here, '.baseline'), { recursive: true });
  fs.writeFileSync(path.join(here, '.baseline', 'REF.txt'), `${ref}\n${sha}\n${new Date().toISOString()}\n`);
  if (run.status !== 0) {
    console.error('撮影の途中で失敗した画面があります（上のログ）。撮れた分だけ基準にしました。');
    process.exitCode = 1;
  } else {
    console.log('基準画像を test/visual/.baseline/ に作りました。次は `npx playwright test` で比べます。');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
