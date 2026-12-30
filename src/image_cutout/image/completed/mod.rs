//! 保存用の最終画像（元サイズ）。`/save` で生成、`/get-completed` で取得。
//! 背景が透明なら WebP（quality 95 / method 2）、白なら JPEG（`background.rs` の `SaveBackground`）。

pub mod background;
pub mod completed_image;
pub mod completed_service;
pub mod generator;
pub mod storage;
