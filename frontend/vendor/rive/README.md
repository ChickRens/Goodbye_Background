# Rive の実行部（@rive-app/canvas-lite 2.61.0）

`js/kiwi-rive.js` がキーウィを Rive で動かすときに読む。npm の `@rive-app/canvas-lite@2.61.0` から
`rive.js`（UMD 版）と `rive.wasm` だけをそのまま写した。ライセンスは MIT（https://github.com/rive-app/rive-wasm）。

- lite を選んだ理由: キーウィは図形だけで文字・音を使わないので、lite の機能で足りる。wasm が約 0.9MB（通常版は約 2.4MB）
- wasm は自分のサーバーから読む（`RuntimeLoader.setWasmUrl`）。Rive の CDN へは取りに行かない
- 版を上げるときは 2 つとも差し替え、`kiwi-rive.js` の `?v=` も合わせる
