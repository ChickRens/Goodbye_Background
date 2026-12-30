//! `POST /upload` ハンドラ。
//!
//! multipart の `file` フィールドを読み、`App::upload` を `spawn_blocking` で実行する。
//! 複数ファイルを送っても2枚目以降は無視される。
//!
//! ボディ上限は `router.rs` の `DefaultBodyLimit`（10MB）。

use std::sync::Arc;

use axum::{
    Json,
    extract::{Multipart, Query, State},
};
use tokio::task::spawn_blocking;

use crate::{
    api::handler::image_cutout::{
        multipart_file::read_file_field,
        upload::{request::UploadQuery, response::UploadResponse},
    },
    composition::wiring::App,
    image_cutout::image_io::upload::input::UploadInput,
    presentation::errors::{app_error::AppError, presentation_error::PresentationError},
};

#[axum::debug_handler]
pub async fn upload(
    State(app): State<Arc<App>>,
    Query(query): Query<UploadQuery>,
    mut multipart: Multipart,
) -> Result<Json<UploadResponse>, AppError> {
    let bytes = read_file_field(&mut multipart).await?;
    println!("Uploading");

    let input = UploadInput::new(bytes.to_vec(), query.reduced);

    // SAM2 推論・画像処理は CPU を長時間使うので、tokio のワーカーを塞がないよう
    // blocking スレッドで実行する。`??` の1つ目は JoinError（panic 等）、2つ目はユースケースのエラー。
    let output = spawn_blocking(move || app.upload(input))
        .await
        .map_err(|err| PresentationError::BlockingTask(err.to_string()))??;

    let (session_id, image_id) = output.session_id_and_image_id();
    Ok(Json(UploadResponse::new(*session_id.value(), *image_id.value())))
}
