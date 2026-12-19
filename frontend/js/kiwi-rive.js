// キーウィを Rive（rive/kiwi/ で作る .riv）で動かす。kiwi.js の mountKiwi から使う。
// Rive の実行部（vendor/rive/。@rive-app/canvas-lite）は、最初にキーウィを Rive で出すときに 1 回だけ読み込む。
// .riv も 1 回だけ読み、ページの中のキーウィ全部で使い回す。どこかで失敗したら null を返し、呼び出し側は SVG のまま動かす。
//
// .riv の中で使う名前（rive/kiwi/data/view_models.rml と合わせる）:
//   mode        … 続く姿。0 = 立つ, 1 = 走る, 2 = しょんぼり
//   hop         … 合図。1 回喜びジャンプして、mode の姿に戻る
//   poke        … 合図。タップされた反応（びっくりして跳ね、ふりふりして、mode の姿に戻る）
//   shadowColor … 足元の影の色

const RUNTIME_JS = 'vendor/rive/rive.js?v=2.61.0';
const RUNTIME_WASM = 'vendor/rive/rive.wasm?v=2.61.0';

// pose の名前 → mode の数（hop は合図なので、ここには無い）
export const RIVE_MODE = Object.freeze({ stand: 0, run: 1, sad: 2 });
// 影の色（kiwi.js の C.shadowLight / C.shadowDark と同じ色。R, G, B）
const SHADOW = { light: [0xc2, 0xdc, 0xff], dark: [0x00, 0x12, 0x3d] };

let runtimePromise = null;
const filePromises = new Map();

// <script> で UMD 版を読み、window.rive を返す（このサイトはビルドしないので、ES モジュールとしては読めない）
function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = new Promise((resolve, reject) => {
      if (window.rive) { resolve(window.rive); return; }
      const s = document.createElement('script');
      s.src = RUNTIME_JS;
      s.async = true;
      s.onload = () => (window.rive ? resolve(window.rive) : reject(new Error('rive runtime missing')));
      s.onerror = () => reject(new Error('rive runtime failed to load'));
      document.head.appendChild(s);
    }).then((rive) => {
      // wasm は自分のサーバーから読む（既定の CDN へは取りに行かない）。予備の wasm・スレッド版は使わない
      rive.RuntimeLoader.setWasmUrl(new URL(RUNTIME_WASM, document.baseURI).href);
      rive.RuntimeLoader.setWasmFallbackUrl(null);
      rive.RuntimeLoader.setWasmThreadsUrl(null);
      return rive;
    });
    runtimePromise.catch(() => {}); // 失敗は呼び出し側で扱う（未処理の Promise の警告を出さない）
  }
  return runtimePromise;
}

function loadFile(rive, src) {
  if (!filePromises.has(src)) {
    const file = new rive.RiveFile({ src, enableRiveAssetCDN: false });
    const p = file.init().then(() => file);
    p.catch(() => filePromises.delete(src)); // 次に開いたページでもう一度試せるように
    filePromises.set(src, p);
  }
  return filePromises.get(src);
}

// canvas に Rive のキーウィを出す。うまくいけば { setPose, setVisible, destroy }、だめなら null。
// pose の初期値は 'stand' | 'run' | 'sad' | 'hop'。facing（左右）は canvas の CSS で反転する（kiwi.css）
export async function mountRiveKiwi(canvas, src, { pose = 'stand', ground = 'light' } = {}) {
  let rive;
  let file;
  try {
    rive = await loadRuntime();
    file = await loadFile(rive, src);
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    let inst = null;
    const fail = () => {
      if (inst) inst.cleanup();
      resolve(null);
    };
    try {
      inst = new rive.Rive({
        canvas,
        riveFile: file,
        stateMachines: 'Kiwi',
        autoplay: true,
        autoBind: true,
        // 置き場は「元の 340x270 の箱」。canvas はその上に頭の余白（70）を足した 340x340 で、下にそろえて置く（kiwi.css）
        layout: new rive.Layout({ fit: rive.Fit.Contain, alignment: rive.Alignment.BottomCenter }),
        shouldDisableRiveListeners: true, // 触っても何も起きない飾り
        onLoadError: fail,
        onLoad: () => {
          inst.resizeDrawingSurfaceToCanvas();
          const vm = inst.viewModelInstance;
          const mode = vm && vm.number('mode');
          const hop = vm && vm.trigger('hop');
          const poke = vm && vm.trigger('poke');
          const shadow = vm && vm.color('shadowColor');
          if (!mode || !hop) { fail(); return; }
          if (shadow) shadow.argb(255, ...(SHADOW[ground] ?? SHADOW.light));
          let destroyed = false;
          const api = {
            setPose(next) {
              if (destroyed) return;
              if (next === 'hop') {
                // 跳び終わると .riv の中で立ち姿へ戻る。走っている途中でも跳ぶよう、先に mode を立つにする
                mode.value = RIVE_MODE.stand;
                hop.trigger();
                return;
              }
              mode.value = RIVE_MODE[next] ?? RIVE_MODE.stand;
            },
            // タップされた反応。.riv に poke が無い（古い .riv）ときは何もしない
            poke() {
              if (!destroyed && poke) poke.trigger();
            },
            // 画面の外・タブが裏の間は描くのを止める（戻ると続きから）
            setVisible(on) {
              if (destroyed) return;
              if (on) inst.startRendering(); else inst.stopRendering();
            },
            resize() { if (!destroyed) inst.resizeDrawingSurfaceToCanvas(); },
            destroy() {
              if (destroyed) return;
              destroyed = true;
              inst.cleanup();
            },
          };
          api.setPose(pose);
          resolve(api);
        },
      });
    } catch {
      fail();
    }
  });
}
