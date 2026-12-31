//! 画像セグメンテーション（SAM2）の本体と前後処理。
//!
//! 処理パイプライン（`segmenter_sam2.rs`）:
//! 1. `/upload` 時: 1024x1024 画像 → image encoder → `SAM2StaticContext`（特徴量。セッション中不変）
//! 2. `/segment` 等: ポイント座標(元画像座標) → 1024 座標に変換 → prompt encoder → mask decoder
//!    → 256x256 マスク（ロジット）
//! 3. `mask_checkerboard`: ロジットに乗った 2 マス周期の市松模様を消す（残すと、髪の中に点々の穴が開く）
//! 4. `mask_resizer`: 256x256 → 出力サイズへバイリニア補間（ロジットのまま）。
//!    出力サイズは segment/undo/redo ならプレビュー解像度、save なら元画像サイズ
//! 5. `mask_smoother`: 縁の近くだけ、写真の色を手がかりに輪郭へ合わせ直す（0〜1 のアルファになる）
//! 6. `hair_strands`: 背景が無地に近ければ、マスクから漏れた毛先を足し、髪の隙間の背景を抜く
//! 7. `mask_applier`: アルファチャンネルに書き込む
//! 8. `foreground_colors`: 半透明の縁に混ざった背景の色を消す
//!    （`box_filter`・`min_max_filter`・`small_guide` は 5・6・8 の部品。ロジットに sigmoid は掛けないこと）

pub mod box_filter;
pub mod error;
pub mod foreground_colors;
pub mod hair_strands;
pub mod mask_applier;
pub mod mask_checkerboard;
pub mod mask_resizer;
pub mod mask_smoother;
pub mod min_max_filter;
pub mod prepare_service;
pub mod sam2_data;
pub mod segment_service;
pub mod segmented_image;
pub mod segmenter;
pub mod segmenter_sam2;
pub mod small_guide;
