//! セッション = 「どの元画像を編集しているか」の対応。`/upload` で作られる。
//!
//! ブラウザは大きな写真を縮小してから送り、すぐ編集を始められるようにする（`/upload?reduced=true`）。
//! そのとき `image_id` は縮小版で、保存に使う元の写真は後から `/upload-original` で届く（`FullImage`）。

use crate::{image_cutout::image::image::id::ImageId, image_cutout::session::id::SessionId};

/// 保存（`/save`）に使う、元の解像度の写真。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FullImage {
    /// `/upload` で受け取った画像がそのまま元の写真。
    SameAsUploaded,
    /// `/upload` で受け取ったのは縮小版で、元の写真はまだ届いていない。
    Awaiting,
    /// 縮小版の後から届いた元の写真。
    Attached(ImageId),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    session_id: SessionId,
    image_id: ImageId,
    full_image: FullImage,
}

impl Session {
    pub fn new(session_id: SessionId, image_id: ImageId) -> Self {
        Self {
            session_id,
            image_id,
            full_image: FullImage::SameAsUploaded,
        }
    }

    /// 縮小版で始めるセッション。元の写真が届くまで保存できない。
    pub fn awaiting_full_image(session_id: SessionId, reduced_image_id: ImageId) -> Self {
        Self {
            session_id,
            image_id: reduced_image_id,
            full_image: FullImage::Awaiting,
        }
    }

    pub fn with_full_image(&self, full_image_id: ImageId) -> Self {
        Self {
            full_image: FullImage::Attached(full_image_id),
            ..self.clone()
        }
    }

    pub fn full_image(&self) -> FullImage {
        self.full_image
    }

    pub fn session_id(&self) -> &SessionId {
        &self.session_id
    }

    /// 編集に使う画像（点の座標はこの画像の画素で持つ）。
    pub fn image_id(&self) -> &ImageId {
        &self.image_id
    }
}
