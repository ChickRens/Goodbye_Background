//! `POST /admin/session` の本文。

use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct StartAdminSessionRequest {
    pub token: Option<String>,
}
