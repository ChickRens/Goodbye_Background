//! `/upload` のクエリ。本文は multipart（`file`）。

#[derive(serde::Deserialize)]
pub struct UploadQuery {
    /// ブラウザで縮小した画像か。true なら、保存の前に元の写真を `/upload-original` で送る必要がある。
    /// 付いていなければ、受け取った画像をそのまま保存にも使う（以前の画面からの送信はこちら）。
    #[serde(default)]
    pub reduced: bool,
}
