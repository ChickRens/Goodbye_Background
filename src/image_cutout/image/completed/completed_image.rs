//! 保存用最終画像（エンコード済み）。透明の背景は WebP、白い背景は JPEG。

use crate::image_cutout::image::image::{id::ImageId, image::Image};

/// エンコード済みのバイト列の形式。`/get-completed` の Content-Type になる
/// （フロントはこれを見てファイルの拡張子を決める）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompletedImageFormat {
    WebP,
    Jpeg,
}

impl CompletedImageFormat {
    pub fn content_type(self) -> &'static str {
        match self {
            Self::WebP => "image/webp",
            Self::Jpeg => "image/jpeg",
        }
    }
}

#[derive(Debug, Clone)]
pub struct CompletedImage {
    image: Image,
    format: CompletedImageFormat,
}

impl CompletedImage {
    pub fn new(image: Image, format: CompletedImageFormat) -> Self {
        Self { image, format }
    }

    pub fn into_image(self) -> Image {
        self.image
    }

    pub fn image_id(&self) -> ImageId {
        *self.image.image_id()
    }

    pub fn format(&self) -> CompletedImageFormat {
        self.format
    }
}
