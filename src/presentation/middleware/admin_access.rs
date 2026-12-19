//! 管理者のリクエストに印（`AdminAccess`）を付けるミドルウェア。ルーター全体の一番外側に掛ける。
//!
//! 記録する側はこの印を見て、管理者の分を DB に入れない:
//! - `track_usage`（利用ログ `usage_records`）
//! - `POST /track-visit`（流入元 `visit_records`）
//! - `POST /track-experiment`（A/B テスト `experiment_events`）

use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Request, State},
    http::Response,
    middleware::Next,
};

use crate::presentation::admin::{AdminAccess, AdminGate};

pub async fn mark_admin(
    State(gate): State<Arc<AdminGate>>,
    mut request: Request,
    next: Next,
) -> Response<Body> {
    // 外から `AdminAccess` を偽って入れる道は無い（リクエスト拡張はサーバーの中だけのもの）が、念のため毎回決め直す
    request.extensions_mut().remove::<AdminAccess>();
    if gate.is_admin(request.headers()) {
        request.extensions_mut().insert(AdminAccess);
    }
    next.run(request).await
}

/// このリクエストを記録してよいか（管理者なら false）。
pub fn should_record(request_extensions: &axum::http::Extensions) -> bool {
    request_extensions.get::<AdminAccess>().is_none()
}
