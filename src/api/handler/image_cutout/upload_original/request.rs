//! `/upload-original` のクエリ。本文は multipart（`file`）。

#[derive(serde::Deserialize)]
pub struct UploadOriginalQuery {
    /// 縮小版を送った `/upload` が返した session_id。
    pub session_id: String,
}
