//! セッションのエラー。
//!
//! - `SessionIdError`: SessionId のパース失敗
//! - `FullImageError`: 元の写真（縮小版の後から届くもの）の状態が合わない

use crate::{
    common::traits::ErrorType::{Conflict, InvalidInput},
    leaf_error,
};

leaf_error!(
    pub enum SessionIdError {
        InvalidSessionId => ("INVALID_SESSION_ID", InvalidInput),
    }
);

leaf_error!(
    pub enum FullImageError {
        NotReady => ("FULL_IMAGE_NOT_READY", Conflict),
        NotExpected => ("FULL_IMAGE_NOT_EXPECTED", Conflict),
        Mismatch => ("FULL_IMAGE_MISMATCH", InvalidInput),
    }
);
