//! `GET /admin/session` の返り値。

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct AdminSessionResponse {
    /// 管理者の仕組みが有効か（サーバーに `ADMIN_TOKEN` が正しく設定されているか）
    pub enabled: bool,
    /// このブラウザが管理者か（= 使った分が記録されないか）
    pub admin: bool,
}
