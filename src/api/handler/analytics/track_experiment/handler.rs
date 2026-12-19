//! `POST /track-experiment` ハンドラ。A/B テストの出来事を記録する（利用ログ `usage_records` には入れない）。
//!
//! `/track-visit` と同じく計測のための呼び出しなので、本文が読めない・値が決まった形でない・
//! `client-id` が無いなどのときも記録せずに **常に 204** を返す（フロントは結果を見ない）。

use std::sync::Arc;

use axum::{
    body::Bytes,
    extract::State,
    http::{Extensions, HeaderMap, StatusCode},
};
use uuid::Uuid;

use crate::{
    presentation::middleware::admin_access::should_record,
    analytics::experiment_tracking::{event::ExperimentEvent, experiment_recorder::ExperimentRecorder},
    api::handler::analytics::track_experiment::request::TrackExperimentRequest,
};

pub async fn track_experiment(
    State(experiments): State<Arc<dyn ExperimentRecorder>>,
    extensions: Extensions,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    // 管理者（`presentation::admin`）の分は記録しない
    if !should_record(&extensions) {
        return StatusCode::NO_CONTENT;
    }
    let request: TrackExperimentRequest = serde_json::from_slice(&body).unwrap_or_default();
    let client_id = headers
        .get("client-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::parse_str(value).ok());
    let event = ExperimentEvent::new(
        client_id,
        request.experiment.as_deref(),
        request.variant.as_deref(),
        request.event.as_deref(),
    );
    if let Some(event) = event {
        experiments.record(event);
    }
    StatusCode::NO_CONTENT
}
