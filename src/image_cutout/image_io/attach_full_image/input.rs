//! 元の写真の追加の入力。

use crate::image_cutout::session::id::SessionId;

pub struct AttachFullImageInput {
    session_id: SessionId,
    image: Vec<u8>,
}

impl AttachFullImageInput {
    pub fn new(session_id: SessionId, image: Vec<u8>) -> Self {
        Self { session_id, image }
    }

    pub fn into_parts(self) -> (SessionId, Vec<u8>) {
        (self.session_id, self.image)
    }
}
