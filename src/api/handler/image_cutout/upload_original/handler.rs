//! `POST /upload-original?session_id=…` ハンドラ。縮小版で始めたセッションに、保存用の元の写真を追加する。
//!
//! 編集の裏で送られるので SAM2 は動かさない（デコードして保存するだけ）。返すものは無い（204）。

use std::sync::Arc;

use axum::{
    extract::{Multipart, Query, State},
    http::StatusCode,
};
use tokio::task::spawn_blocking;

use crate::{
    api::handler::image_cutout::{
        multipart_file::read_file_field, upload_original::request::UploadOriginalQuery,
    },
    composition::wiring::App,
    image_cutout::{
        image_io::attach_full_image::input::AttachFullImageInput, session::id::SessionId,
    },
    presentation::errors::{app_error::AppError, presentation_error::PresentationError},
};

#[axum::debug_handler]
pub async fn upload_original(
    State(app): State<Arc<App>>,
    Query(query): Query<UploadOriginalQuery>,
    mut multipart: Multipart,
) -> Result<StatusCode, AppError> {
    let session_id = SessionId::from_str(&query.session_id).map_err(PresentationError::from)?;
    let bytes = read_file_field(&mut multipart).await?;

    let input = AttachFullImageInput::new(session_id, bytes.to_vec());
    spawn_blocking(move || app.attach_full_image(input))
        .await
        .map_err(|err| PresentationError::BlockingTask(err.to_string()))??;

    Ok(StatusCode::NO_CONTENT)
}
