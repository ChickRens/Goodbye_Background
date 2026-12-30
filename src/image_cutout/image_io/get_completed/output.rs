//! 完成画像取得の出力（エンコード済みのバイト列 + 形式）。

use crate::image_cutout::image::completed::completed_image::CompletedImageFormat;

pub struct GetCompletedOutput {
    data: Vec<u8>,
    format: CompletedImageFormat,
}

impl GetCompletedOutput {
    pub fn new(data: Vec<u8>, format: CompletedImageFormat) -> Self {
        Self { data, format }
    }

    pub fn format(&self) -> CompletedImageFormat {
        self.format
    }

    pub fn into_data(self) -> Vec<u8> {
        self.data
    }
}
