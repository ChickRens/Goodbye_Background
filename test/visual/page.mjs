// 画面を開いて、撮れる状態（動きが止まり、字と絵が読み込み済み）にするまで
export async function load(page, screen) {
  // 読み込み中のレイアウトシフト（CLS）を数えておく
  await page.addInitScript(() => {
    // 利用者 ID を固定する（A/B テストの振り分けなど、ID で見た目が変わる所を毎回同じにする）
    try {
      if (!localStorage.getItem('goodbye-background:client-id')) {
        localStorage.setItem('goodbye-background:client-id', '00000000-0000-4000-8000-000000000000');
      }
    } catch { /* localStorage が使えない */ }
    window.__vtCls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__vtCls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    } catch { /* 古いブラウザ */ }
  });
  await page.goto(screen.path, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  if (screen.setup) await screen.setup(page);
  await settle(page);
}

// 動画を同じ時刻で止め、絵の読み込みとレイアウトの確定を待つ
export async function settle(page) {
  await page.evaluate(async () => {
    const videos = [...document.querySelectorAll('video')];
    await Promise.all(videos.map(async (v) => {
      v.pause();
      if (!v.currentSrc || v.readyState < 1) return;
      const t = Math.min(1.5, (v.duration || 3) / 2);
      if (Math.abs(v.currentTime - t) < 0.01) return;
      await new Promise((resolve) => {
        const done = () => resolve();
        v.addEventListener('seeked', done, { once: true });
        setTimeout(done, 3000);
        v.currentTime = t;
      });
    }));
    await Promise.all([...document.images].map((img) => (img.complete ? null : img.decode().catch(() => {}))));
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}
