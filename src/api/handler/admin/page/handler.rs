//! `GET /admin` ハンドラ。合言葉を入れて「このブラウザを管理者にする／やめる」ページを返す。
//!
//! `frontend/` には置かない（静的サイトの一部にしない・書体の部分集合に文字を足さない）。
//! ページはシステムの書体だけを使う。

use axum::{
    http::{
        HeaderValue,
        header::{CACHE_CONTROL, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
};

const PAGE: &str = include_str!("admin.html");

pub async fn admin_page() -> Response {
    let mut response = PAGE.into_response();
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        "x-robots-tag",
        HeaderValue::from_static("noindex, nofollow"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    response
}
