//! `GET / POST / DELETE /admin/session` ハンドラ。管理者のクッキーを確かめる・付ける・消す。
//!
//! 合言葉の比較は `AdminGate`（定数時間）。間違いは 401 を返し、ログには合言葉を出さない。

use std::sync::Arc;

use axum::{
    Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header::SET_COOKIE},
    response::{IntoResponse, Response},
};
use serde_json::json;

use crate::{
    api::handler::admin::session::{
        request::StartAdminSessionRequest, response::AdminSessionResponse,
    },
    presentation::admin::{AdminGate, clear_cookie_header, set_cookie_header},
};

pub async fn get_admin_session(
    State(gate): State<Arc<AdminGate>>,
    headers: HeaderMap,
) -> Json<AdminSessionResponse> {
    Json(AdminSessionResponse {
        enabled: gate.is_enabled(),
        admin: gate.is_admin(&headers),
    })
}

pub async fn start_admin_session(State(gate): State<Arc<AdminGate>>, body: Bytes) -> Response {
    if !gate.is_enabled() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"code": "ADMIN_DISABLED"})),
        )
            .into_response();
    }
    let request: StartAdminSessionRequest = serde_json::from_slice(&body).unwrap_or_default();
    let Some(value) = request
        .token
        .as_deref()
        .and_then(|token| gate.cookie_value_for(token))
    else {
        println!("[admin] 管理者の合言葉が違うリクエストがありました");
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"code": "INVALID_ADMIN_TOKEN"})),
        )
            .into_response();
    };
    with_cookie(
        StatusCode::NO_CONTENT.into_response(),
        &set_cookie_header(&value),
    )
}

pub async fn end_admin_session() -> Response {
    with_cookie(
        StatusCode::NO_CONTENT.into_response(),
        &clear_cookie_header(),
    )
}

fn with_cookie(mut response: Response, cookie: &str) -> Response {
    let value = HeaderValue::from_str(cookie).expect("クッキーは 16 進と決まった文字だけ");
    response.headers_mut().insert(SET_COOKIE, value);
    response
}
