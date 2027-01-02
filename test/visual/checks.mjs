// ページの中で動かす数値チェック。page.evaluate に関数ごと渡すので、外の変数は使えない（引数で渡す）。
//
//   overflow    横はみ出し: 画面の左右からはみ出して見えている要素と、ページが横にスクロールできてしまうこと
//   occlusion   重なり: 文字の上に別の要素がかぶって隠れていること（elementsFromPoint で文字の行の真ん中を調べる）
//   wrap        折り返し: ボタンの中の 1 つの文言が 2 行以上に折れていること
//   rects/moved ずれ: 操作（「くわしく」を開くなど）の前後で、操作した場所の外の要素が動いたこと
//
// どれも「見つけたものの一覧」を返すだけで、合否は spec 側で決める。

/** 要素を人が探しやすい短い名前にする（id、class、文言の頭） */
export function describeSource() {
  return `function describe(el) {
    if (!el || el.nodeType !== 1) return String(el);
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    const text = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
    if (text) s += ' 「' + text.slice(0, 24) + (text.length > 24 ? '…' : '') + '」';
    return s;
  }
  function isShown(el) {
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (Number(cs.opacity) === 0) return false;
      if (a.hidden) return false;
      // 読み上げ専用（visually-hidden）: clip で 1px に切ってあるもの
      if (cs.clip && cs.clip !== 'auto' && cs.position === 'absolute') return false;
      if (cs.clipPath && /inset\\(50%/.test(cs.clipPath)) return false;
    }
    // 閉じた details の中身
    const d = el.closest('details');
    if (d && !d.open && !el.closest('summary') && el !== d) return false;
    return true;
  }`;
}

/** 横はみ出し。ignore に当てはまる要素（とその中身）は数えない */
export function overflow({ ignore, helpers }) {
  // eslint-disable-next-line no-new-func
  const { describe, isShown } = new Function(helpers + '; return { describe, isShown };')();
  const vw = document.documentElement.clientWidth;
  const pageScroll = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
  const found = [];
  const reported = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (ignore.some((sel) => el.closest(sel))) continue;
    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (!isShown(el)) continue;
    // 先祖が overflow で切っていれば、見えている部分だけで考える（html/body で切られたものは「切れて見えない」ので数える）
    let left = r.left, right = r.right;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.contain.includes('paint')) {
        const ar = a.getBoundingClientRect();
        left = Math.max(left, ar.left);
        right = Math.min(right, ar.right);
      }
      if (cs.position === 'fixed') break;
    }
    if (right - left < 1) continue;
    const over = Math.max(right - vw, -left);
    if (over <= 1) continue;
    // いちばん外側のものだけ報告する（中身まで並べると読めない）
    let anc = el.parentElement;
    while (anc && !reported.has(anc)) anc = anc.parentElement;
    reported.add(el);
    if (anc) continue;
    found.push({ element: describe(el), overPx: Math.round(over), left: Math.round(left), right: Math.round(right), viewport: vw });
  }
  return { pageScroll, found };
}

/** 文字の上に別の要素がかぶっている所。ignore は「かぶせてよい」要素（飾り） */
export function occlusion({ ignore, helpers }) {
  const { describe, isShown } = new Function(helpers + '; return { describe, isShown };')();
  const found = [];
  const seen = new Set();
  const startY = window.scrollY;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue.trim()) continue;
    const el = n.parentElement;
    if (!el || ['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'OPTION'].includes(el.tagName)) continue;
    if (el.closest('[aria-hidden="true"]') && el.closest('svg')) continue;
    if (!isShown(el)) continue;
    texts.push(n);
  }
  for (const n of texts) {
    const el = n.parentElement;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width >= 4 && r.height >= 4);
    for (const r0 of rects) {
      // その行が画面の真ん中に来るようにスクロールしてから調べる（elementsFromPoint は画面の中しか見ない）
      const absY = r0.top + window.scrollY;
      window.scrollTo({ top: Math.max(0, absY - window.innerHeight / 2), left: 0, behavior: 'instant' });
      const r = (() => {
        const all = [...range.getClientRects()].filter((x) => x.width >= 4 && x.height >= 4);
        return all.find((x) => Math.abs(x.top + window.scrollY - absY) < 1 && Math.abs(x.left - r0.left) < 1) || r0;
      })();
      // 行の左・真ん中・右 × 上寄り・真ん中・下寄りの 9 点を見る（字の上半分だけ、端だけかぶるのも拾う）
      const points = [];
      for (const fy of [0.3, 0.5, 0.7]) {
        for (const xs of [r.left + Math.min(6, r.width / 4), r.left + r.width / 2, r.right - Math.min(6, r.width / 4)]) {
          points.push([xs, r.top + r.height * fy]);
        }
      }
      for (const [xs, ys] of points) {
        if (xs < 0 || xs >= document.documentElement.clientWidth || ys < 0 || ys >= window.innerHeight) continue;
        const stack = document.elementsFromPoint(xs, ys);
        // 自分（か子孫）が積み重なりのどこにいるか。いなければ pointer-events:none などで調べられないので飛ばす
        const idx = stack.findIndex((s) => s === el || el.contains(s));
        if (idx <= 0) continue;
        // 透明な物（ファイル選択の input を枠に重ねる、など）は見た目を隠さないので数えない
        const cover = stack.slice(0, idx).find((s) => !s.contains(el) && !el.contains(s) && isShown(s) && !ignore.some((sel) => s.closest(sel)));
        if (!cover) continue;
        const key = describe(el) + ' <- ' + describe(cover);
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ text: describe(el), coveredBy: describe(cover), at: { x: Math.round(xs), y: Math.round(ys + window.scrollY) } });
      }
    }
  }
  window.scrollTo({ top: startY, left: 0, behavior: 'instant' });
  return found;
}

/** ボタンの中の 1 つの文言が 2 行以上に折れている所 */
export function wrap({ selector, ignore, helpers }) {
  const { describe, isShown } = new Function(helpers + '; return { describe, isShown };')();
  const found = [];
  for (const btn of document.querySelectorAll(selector)) {
    if (ignore.some((sel) => btn.closest(sel))) continue;
    if (!isShown(btn)) continue;
    const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.trim() || !isShown(n.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const tops = [];
      for (const r of range.getClientRects()) {
        if (r.width < 1) continue;
        if (!tops.some((t) => Math.abs(t - r.top) < 4)) tops.push(r.top);
      }
      if (tops.length > 1) {
        found.push({ button: describe(btn), text: n.nodeValue.trim().slice(0, 30), lines: tops.length, width: Math.round(btn.getBoundingClientRect().width) });
        break;
      }
    }
  }
  return found;
}

/** 全要素の位置（ページ上の座標）。操作の前後で比べる */
export function rects() {
  return [...document.body.querySelectorAll('*')].map((el) => {
    const r = el.getBoundingClientRect();
    return [Math.round((r.left + window.scrollX) * 10) / 10, Math.round((r.top + window.scrollY) * 10) / 10, Math.round(r.width), Math.round(r.height)];
  });
}

/**
 * 操作の前後で動いた要素。scope（操作した場所）の中と先祖は数えない。
 * 操作した場所より下にあって、真下へ押し下げられただけの物は数えない（開いた分だけ下が下がるのは普通の動き）。
 * 数えるのは、横や上にある物が動いたとき（12/19 の「くわしく」を開くとスマホとキーウィが下がった、など）
 */
export function moved({ before, scope, ignore, helpers }) {
  const { describe, isShown } = new Function(helpers + '; return { describe, isShown };')();
  const scopeEl = document.querySelector(scope);
  const all = [...document.body.querySelectorAll('*')];
  const scopeBefore = scopeEl ? before[all.indexOf(scopeEl)] : null;
  const scopeBottom = scopeBefore ? scopeBefore[1] + scopeBefore[3] : Infinity;
  const found = [];
  const reported = new Set();
  all.forEach((el, i) => {
    const b = before[i];
    if (!b) return;
    if (scopeEl && (scopeEl.contains(el) || el.contains(scopeEl))) return;
    if (ignore.some((sel) => el.closest(sel))) return;
    if (!isShown(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dx = r.left + window.scrollX - b[0];
    const dy = r.top + window.scrollY - b[1];
    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return;
    if (Math.abs(dx) <= 1 && dy > 0 && b[1] >= scopeBottom - 1) return;
    // 動いた要素の中身は一緒に動くので、いちばん外側だけ報告する
    let anc = el.parentElement;
    while (anc && !reported.has(anc)) anc = anc.parentElement;
    reported.add(el);
    if (anc) return;
    found.push({ element: describe(el), dx: Math.round(dx), dy: Math.round(dy) });
  });
  return found;
}

/**
 * ホームの例（.showcase）が「1 画面に 1 つ」になっているか。
 * それぞれの例を画面の上端にそろえたとして、次を調べる。
 *   problems  1 画面に満たない・中身がはみ出す・別の例が同じ画面に見えている・絵に枠線がある・角が丸くない
 *   examples  例ごとの高さ（画面より何 px 高いか）と、絵 1 枚の幅、文字の組と絵の組の幅、見出しの大きさと行数（確認は spec 側で決める）
 */
export function onePerScreen() {
  // 常に上に出ているヘッダーの下が、例を見せられる高さ（固定しない低い画面では画面の高さそのまま）
  const header = document.querySelector('.site-header');
  const headerPx = getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0;
  const vh = window.innerHeight - headerPx;
  const top = (el) => el.getBoundingClientRect().top + window.scrollY;
  const bottom = (el) => el.getBoundingClientRect().bottom + window.scrollY;
  const shown = [...document.querySelectorAll('.showcase')].filter((el) => !el.hidden);
  const problems = [];
  const examples = shown.map((el) => {
    const name = el.id;
    const from = top(el);
    const height = el.getBoundingClientRect().height;
    if (height < vh - 1) problems.push(`${name}: 高さ ${Math.round(height)}px が画面（${vh}px）に足りない`);
    for (const part of el.querySelectorAll('h2, p, .photo')) {
      if (top(part) < from - 1 || bottom(part) > from + height + 1) problems.push(`${name}: ${part.className || part.tagName} が例の外にはみ出している`);
    }
    for (const other of shown) {
      if (other === el) continue;
      for (const part of other.querySelectorAll('h2, p, .photo')) {
        if (bottom(part) > from + 1 && top(part) < from + vh - 1) problems.push(`${name}: 同じ画面に ${other.id} の ${part.className || part.tagName} が見えている`);
      }
    }
    const photos = [...el.querySelectorAll('.photo')];
    for (const photo of photos) {
      const cs = getComputedStyle(photo);
      const border = ['Top', 'Right', 'Bottom', 'Left'].map((s) => parseFloat(cs[`border${s}Width`]));
      if (border.some((w) => w > 0)) problems.push(`${name}: ${photo.className} に枠線がある（${border.join(' ')}px）`);
      if (parseFloat(cs.borderTopLeftRadius) < 16) problems.push(`${name}: ${photo.className} の角が丸くない`);
    }
    const h2 = el.querySelector('h2');
    const width = (sel) => Math.round(el.querySelector(sel).getBoundingClientRect().width);
    return {
      name,
      overPx: Math.round(height - vh),
      photoWidths: photos.map((p) => Math.round(p.getBoundingClientRect().width)),
      textGroup: width('.showcase-text'),
      pictureGroup: width('.example'),
      headingPx: parseFloat(getComputedStyle(h2).fontSize),
      headingLines: Math.round(h2.getBoundingClientRect().height / parseFloat(getComputedStyle(h2).lineHeight)),
    };
  });
  return { problems, examples };
}
