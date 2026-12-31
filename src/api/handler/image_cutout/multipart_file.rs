//! multipart の `file` フィールドを読む（`/upload` と `/upload-original` で共通）。

use axum::{body::Bytes, extract::Multipart};

use crate::presentation::errors::presentation_error::PresentationError;

/// 最初のフィールドが `file` ならその中身を返す。2 つ目以降のフィールドは読まない。
/// 別の名前のフィールドが先に来たらエラー（`UNKNOWN_TAG_NAME`）。
pub async fn read_file_field(multipart: &mut Multipart) -> Result<Bytes, PresentationError> {
    let to_error = |err: axum::extract::multipart::MultipartError| {
        PresentationError::Multipart(err.to_string())
    };
    let field = multipart
        .next_field()
        .await
        .map_err(to_error)?
        .ok_or_else(|| PresentationError::Multipart("Multipart Failed".to_string()))?;

    match field.name() {
        Some("file") => field.bytes().await.map_err(to_error),
        Some(unknown) => Err(PresentationError::UnknownName(unknown.to_string())),
        None => Err(PresentationError::NoName),
    }
}
