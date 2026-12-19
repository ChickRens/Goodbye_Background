//! エンドポイントのハンドラ。機能ごとにサブモジュールへ分ける。
//!
//! ルーティングの定義は `presentation::router`。

pub mod admin;
pub mod analytics;
pub mod image_cutout;
pub mod video_cutout;
