//! save の入力。

use crate::image_cutout::{
    image::completed::background::SaveBackground, session::id::SessionId,
};

pub struct SaveInput {
    session_id: SessionId,
    background: SaveBackground,
}

impl SaveInput {
    pub fn new(session_id: SessionId, background: SaveBackground) -> Self {
        Self {
            session_id,
            background,
        }
    }

    pub fn session_id(&self) -> SessionId {
        self.session_id
    }

    pub fn background(&self) -> SaveBackground {
        self.background
    }
}
