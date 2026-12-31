use std::sync::Arc;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    middleware::from_fn_with_state,
    routing::{get, post},
};
use axum::http::{HeaderValue, header::CACHE_CONTROL};
use tower_http::{services::ServeDir, set_header::SetResponseHeader};

use crate::{
    api::handler::image_cutout::{
        get_completed::handler::get_completed_image, get_preview::handler::get_preview,
        redo::handler::redo, save::handler::save, segment::handler::segment, undo::handler::undo,
        upload::handler::upload, upload_original::handler::upload_original,
    },
    analytics::{
        experiment_tracking::experiment_recorder::ExperimentRecorder,
        visit_tracking::visit_recorder::VisitRecorder,
    },
    api::handler::admin::{
        page::handler::admin_page,
        session::handler::{end_admin_session, get_admin_session, start_admin_session},
    },
    api::handler::analytics::{
        track_experiment::handler::track_experiment, track_visit::handler::track_visit,
    },
    api::handler::video_cutout::{
        create_job::handler::create_video_job, get_job::handler::get_video_job,
        preview_mask::handler::preview_video_mask, report_event::handler::report_video_job_event,
        set_preview_frame::handler::set_preview_frame, start_job::handler::start_video_job,
    },
    composition::{video_wiring::VideoCutoutApp, wiring::App},
    presentation::{
        admin::AdminGate,
        middleware::{admin_access::mark_admin, usage_tracking::track_usage},
    },
    video_cutout::set_preview_frame::usecase::MAX_PREVIEW_IMAGE_BYTES,
};

/// ルーティング定義。画像の API は全て POST（GET の `/get-preview` などもボディに JSON を取るため POST）。
///
/// | パス | ハンドラ | 入力 | 出力 |
/// |---|---|---|---|
/// | `/upload` | `upload` | multipart（フィールド名 `file`）。ブラウザで縮小した画像なら `?reduced=true` | `{session_id, image_id}` |
/// | `/upload-original` | `upload_original` | `?session_id=` + multipart（`file`。`reduced=true` で始めたセッションの元の写真） | 204 |
/// | `/get-preview` | `get_preview` | `{image_id}` | `image/webp` バイナリ |
/// | `/segment` | `segment` | `{session_id, x, y, is_foreground}` | `{image_id}` |
/// | `/undo` | `undo` | `{session_id}` | `{image_id}` |
/// | `/redo` | `redo` | `{session_id}` | `{image_id}` |
/// | `/save` | `save` | `{session_id, background?}`（`transparent`（既定）/ `white`） | `{image_id}`（`/get-completed` 用） |
/// | `/get-completed` | `get_completed_image` | `{image_id}` | `image/webp`（透明）/ `image/jpeg`（白）バイナリ |
///
/// 動画の API は `video_routes` を参照。
///
/// エラー時は `{ "code": "..." }` の JSON（`AppError::into_response`）。
///
/// レイヤーの注意点（axum の `.layer` は「それ以前に追加した route」にだけ掛かる）:
/// - `DefaultBodyLimit` 10MB: アップロード画像の上限。画像のルートと、動画のプレビュー用フレームの登録にだけ掛ける
///   （それ以外の動画の本文は小さい JSON）
/// - `track_usage`: 画像の 8 API と、動画の作成・開始の利用ログを記録する
/// - 動画の取得（ポーリング）・プレビュー・通知は `track_usage` の後に merge するので記録しない
/// - `/track-visit`（流入元の記録。`visit_routes`）と `/track-experiment`（A/B テストの記録。`experiment_routes`）も
///   `track_usage` の後に merge する（`visit_records`・`experiment_events` に別に記録する）
/// - `/admin`・`/admin/session`（管理者。`admin_routes`）も `track_usage` の後に merge する（記録しない）
/// - `fallback_service`: それ以外のパスは `frontend/` ディレクトリを静的配信（相対パス。cwd 依存）
/// - `mark_admin`: **一番外側**。管理者のクッキーがあればリクエストに印を付け、`track_usage`・`/track-visit`・
///   `/track-experiment` はその分を記録しない（`presentation::admin`）
pub fn route(
    app: Arc<App>,
    video: Arc<VideoCutoutApp>,
    visits: Arc<dyn VisitRecorder>,
    experiments: Arc<dyn ExperimentRecorder>,
    admin: Arc<AdminGate>,
) -> Router {
    let (video_tracked, video_untracked) = video_routes(video);
    Router::new()
        .route("/upload", post(upload))
        .route("/upload-original", post(upload_original))
        .route("/get-preview", post(get_preview))
        .route("/segment", post(segment))
        .route("/undo", post(undo))
        .route("/redo", post(redo))
        .route("/get-completed", post(get_completed_image))
        .route("/save", post(save))
        .layer(DefaultBodyLimit::max(10 * 1024 * 1024))
        // 画像と動画で State が違うので、先に画像側の State を確定させてから merge する
        .with_state(app.clone())
        .merge(video_tracked)
        .layer(from_fn_with_state(app, track_usage))
        .merge(video_untracked)
        .merge(visit_routes(visits))
        .merge(experiment_routes(experiments))
        .merge(admin_routes(admin.clone()))
        .fallback_service(static_files("frontend"))
        .layer(from_fn_with_state(admin, mark_admin))
}

/// 管理者のルート（`api::handler::admin` の表を参照）。`track_usage` の外に merge するので利用ログには入らない。
pub fn admin_routes(admin: Arc<AdminGate>) -> Router {
    Router::new()
        .route("/admin", get(admin_page))
        .route(
            "/admin/session",
            get(get_admin_session).post(start_admin_session).delete(end_admin_session),
        )
        .with_state(admin)
}

/// フロントエンドの静的ファイル。`Cache-Control: no-cache` を付ける（2026-11-12）。
/// 付けないとブラウザ（特に iPhone の Safari）が最終更新日時から推測した期間だけ古い JS を使い続け、デプロイ後に
/// 新しい HTML と古い JS、または新旧の JS どうしが混ざって動かなくなる（複数フレームの点のデプロイで実際に起きた）。
/// no-cache は「毎回、変わったかをサーバーに確かめる」意味で、変わっていなければ 304 が返るだけなので重くない。
fn static_files(dir: &str) -> SetResponseHeader<ServeDir, HeaderValue> {
    SetResponseHeader::overriding(
        ServeDir::new(dir).append_index_html_on_directories(true),
        CACHE_CONTROL,
        HeaderValue::from_static("no-cache"),
    )
}

/// 動画切り抜きのルート。（利用ログに記録するもの, 記録しないもの）の 2 つを返す。
///
/// | パス | ハンドラ | 入力 | 出力 | 利用ログ |
/// |---|---|---|---|---|
/// | `POST /video-jobs` | `create_video_job` | `{size_bytes, content_type, start_ms, end_ms}` | 201 `{job_id, upload_url, remaining_today}` | 記録する |
/// | `POST /video-jobs/{id}/start` | `start_video_job` | `{points: [{x, y, label}], background}` | 202 `{phase, failure_code, remaining_today}` | 記録する |
/// | `GET /video-jobs/{id}` | `get_video_job` | なし | 200 `{phase, progress, failure_code, quota_refunded, download_url, remaining_today}` | しない（ポーリング） |
/// | `POST /video-jobs/{id}/preview-frame` | `set_preview_frame` | multipart（`file`。PNG / JPEG、10MB 以下、長辺 2000px 以下） | 204 | しない |
/// | `POST /video-jobs/{id}/preview` | `preview_video_mask` | `{points: [{x, y, label}]}` | 200 `image/png`（グレースケールの alpha。フレームと同じ大きさ）+ ヘッダー `X-Object-Present` | しない |
/// | `POST /internal/video-jobs/{id}/events` | `report_video_job_event` | `WorkerEvent`（HMAC 署名付き） | 204 | しない |
///
/// 利用者向けの 5 つは `client-id` ヘッダー（UUID）が必須（無ければ 400 `MISSING_CLIENT_ID`）。
/// プレビューの 2 つはジョブの持ち主だけ・`created` のときだけ使え、回数を消費しない。
/// IP は `presentation::client_ip`（`TRUSTED_PROXY_HOPS`）で取るので、serve は `into_make_service_with_connect_info` が必要。
pub fn video_routes(video: Arc<VideoCutoutApp>) -> (Router, Router) {
    let tracked = Router::new()
        .route("/video-jobs", post(create_video_job))
        .route("/video-jobs/{id}/start", post(start_video_job))
        .with_state(video.clone());
    let untracked = Router::new()
        .route("/video-jobs/{id}", get(get_video_job))
        .route(
            "/video-jobs/{id}/preview-frame",
            post(set_preview_frame).layer(DefaultBodyLimit::max(MAX_PREVIEW_IMAGE_BYTES)),
        )
        .route("/video-jobs/{id}/preview", post(preview_video_mask))
        .route("/internal/video-jobs/{id}/events", post(report_video_job_event))
        .with_state(video);
    (tracked, untracked)
}

/// 計測のルート（`POST /track-visit`。本文 `{utm_source, utm_medium, utm_campaign, utm_content, landing_path}`、常に 204）。
/// `track_usage` の外に merge するので利用ログには入らない。`App` を使わないのでモデル無しでテストできる。
pub fn visit_routes(visits: Arc<dyn VisitRecorder>) -> Router {
    Router::new().route("/track-visit", post(track_visit)).with_state(visits)
}

/// A/B テストの記録のルート（`POST /track-experiment`。本文 `{experiment, variant, event}`、`client-id` ヘッダー必須、常に 204）。
/// `/track-visit` と同じく `track_usage` の外に merge するので利用ログには入らない。
pub fn experiment_routes(experiments: Arc<dyn ExperimentRecorder>) -> Router {
    Router::new().route("/track-experiment", post(track_experiment)).with_state(experiments)
}

#[cfg(test)]
mod experiment_routes_test {
    use std::sync::{Arc, Mutex};

    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::experiment_routes;
    use crate::analytics::experiment_tracking::{
        event::ExperimentEvent, experiment_recorder::ExperimentRecorder,
    };

    #[derive(Default)]
    struct FakeExperimentRecorder {
        events: Mutex<Vec<ExperimentEvent>>,
    }

    impl ExperimentRecorder for FakeExperimentRecorder {
        fn record(&self, event: ExperimentEvent) {
            self.events.lock().unwrap().push(event);
        }
    }

    async fn post(body: &str, client_id: Option<&str>) -> (StatusCode, Vec<ExperimentEvent>) {
        let recorder = Arc::new(FakeExperimentRecorder::default());
        let router = experiment_routes(recorder.clone());
        let mut request = Request::post("/track-experiment").header("content-type", "application/json");
        if let Some(id) = client_id {
            request = request.header("client-id", id);
        }
        let response = router
            .oneshot(request.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let events = recorder.events.lock().unwrap().clone();
        (response.status(), events)
    }

    const ID: &str = "11111111-2222-4333-8444-555555555555";
    const EXPOSURE: &str = r#"{"experiment": "try-button", "variant": "b", "event": "exposure"}"#;

    #[tokio::test]
    async fn records_an_event_with_client_id() {
        let (status, events) = post(EXPOSURE, Some(ID)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            events,
            vec![ExperimentEvent::new(Some(Uuid::parse_str(ID).unwrap()), Some("try-button"), Some("b"), Some("exposure")).unwrap()]
        );
    }

    #[tokio::test]
    async fn without_valid_client_id_records_nothing_but_still_204() {
        for client_id in [None, Some("not-a-uuid")] {
            let (status, events) = post(EXPOSURE, client_id).await;
            assert_eq!(status, StatusCode::NO_CONTENT);
            assert!(events.is_empty());
        }
    }

    #[tokio::test]
    async fn broken_or_unknown_body_records_nothing_but_still_204() {
        for body in [
            r#"{"experiment": "try-button", "variant": "c", "event": "exposure"}"#,
            r#"{"experiment": "try-button", "variant": "a", "event": "click"}"#,
            r#"{"variant": "a", "event": "exposure"}"#,
            "not json",
            "",
        ] {
            let (status, events) = post(body, Some(ID)).await;
            assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
            assert!(events.is_empty(), "{body}");
        }
    }
}

#[cfg(test)]
mod visit_routes_test {
    use std::sync::{Arc, Mutex};

    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    use uuid::Uuid;

    use super::visit_routes;
    use crate::analytics::visit_tracking::{event::VisitEvent, visit_recorder::VisitRecorder};

    #[derive(Default)]
    struct FakeVisitRecorder {
        events: Mutex<Vec<VisitEvent>>,
    }

    impl VisitRecorder for FakeVisitRecorder {
        fn record(&self, event: VisitEvent) {
            self.events.lock().unwrap().push(event);
        }
    }

    async fn post(body: &str, client_id: Option<&str>) -> (StatusCode, Vec<VisitEvent>) {
        let recorder = Arc::new(FakeVisitRecorder::default());
        let router = visit_routes(recorder.clone());
        let mut request = Request::post("/track-visit").header("content-type", "application/json");
        if let Some(id) = client_id {
            request = request.header("client-id", id);
        }
        let response = router
            .oneshot(request.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let events = recorder.events.lock().unwrap().clone();
        (response.status(), events)
    }

    const YOUTUBE: &str =
        r#"{"utm_source": "youtube", "utm_medium": "longform", "landing_path": "/"}"#;

    #[tokio::test]
    async fn records_a_visit_with_client_id() {
        let id = "11111111-2222-4333-8444-555555555555";
        let (status, events) = post(YOUTUBE, Some(id)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            events,
            vec![VisitEvent::new(Some(Uuid::parse_str(id).unwrap()), Some("youtube"), Some("longform"), None, None, Some("/")).unwrap()]
        );
    }

    #[tokio::test]
    async fn missing_or_invalid_client_id_is_recorded_as_none() {
        for client_id in [None, Some("not-a-uuid")] {
            let (status, events) = post(YOUTUBE, client_id).await;
            assert_eq!(status, StatusCode::NO_CONTENT);
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].client_id(), None);
        }
    }

    #[tokio::test]
    async fn without_source_or_broken_body_records_nothing_but_still_204() {
        for body in [r#"{"utm_medium": "longform"}"#, "not json", ""] {
            let (status, events) = post(body, None).await;
            assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
            assert!(events.is_empty(), "{body}");
        }
    }
}

#[cfg(test)]
mod router_test {
    use std::{net::SocketAddr, sync::Arc};

    use axum::{
        Router,
        body::Body,
        extract::connect_info::MockConnectInfo,
        http::{Request, StatusCode},
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::video_routes;
    use crate::{
        composition::video_wiring::VideoCutoutApp,
        video_cutout::{
            clock_impl::FakeVideoClock,
            signature::sign,
            testing::{FakeStorage, FakeWorker, InMemoryQuota, NOW_MS, png_bytes},
        },
    };

    const SECRET: &str = "test-callback-secret";
    const CLIENT_ID: &str = "11111111-2222-4333-8444-555555555555";

    fn router_for(video: VideoCutoutApp) -> Router {
        router_for_shared(Arc::new(video))
    }

    fn router_for_shared(video: Arc<VideoCutoutApp>) -> Router {
        let (tracked, untracked) = video_routes(video);
        tracked
            .merge(untracked)
            .layer(MockConnectInfo(SocketAddr::from(([203, 0, 113, 7], 40000))))
    }

    fn enabled_router() -> Router {
        router_for(enabled_app())
    }

    fn enabled_app() -> VideoCutoutApp {
        VideoCutoutApp::for_test(
            Arc::new(FakeStorage::new(Some(1_000_000))),
            Arc::new(FakeWorker::new()),
            Arc::new(InMemoryQuota::new()),
            Arc::new(FakeVideoClock::new(NOW_MS)),
            SECRET,
        )
    }

    fn disabled_router() -> Router {
        router_for(VideoCutoutApp::new(Arc::new(InMemoryQuota::new()), None))
    }

    async fn send(router: &Router, request: Request<Body>) -> (StatusCode, Value) {
        let response = router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, body)
    }

    fn post_json(uri: &str, body: Value) -> Request<Body> {
        Request::post(uri)
            .header("client-id", CLIENT_ID)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    fn get(uri: &str) -> Request<Body> {
        Request::get(uri).header("client-id", CLIENT_ID).body(Body::empty()).unwrap()
    }

    fn event(id: &str, body: &Value, signature: Option<String>) -> Request<Body> {
        let body = body.to_string();
        let ts = NOW_MS / 1000;
        let signature = signature.unwrap_or_else(|| sign(SECRET.as_bytes(), ts, body.as_bytes()));
        Request::post(format!("/internal/video-jobs/{id}/events"))
            .header("content-type", "application/json")
            .header("x-signature-timestamp", ts.to_string())
            .header("x-signature", signature)
            .body(Body::from(body))
            .unwrap()
    }

    fn create_body() -> Value {
        json!({"size_bytes": 10_000_000, "content_type": "video/mp4", "start_ms": 1000, "end_ms": 9000})
    }

    fn start_body() -> Value {
        json!({"prompts": [{"time_ms": 1000, "points": [{"x": 0.5, "y": 0.4, "label": "include"}]}], "background": "green"})
    }

    const BOUNDARY: &str = "preview-frame-boundary";

    fn preview_frame_with_client(id: &str, image: &[u8], client_id: &str) -> Request<Body> {
        let mut body = format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"frame.png\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .into_bytes();
        body.extend_from_slice(image);
        body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
        Request::post(format!("/video-jobs/{id}/preview-frame?time_ms=1000"))
            .header("client-id", client_id)
            .header("content-type", format!("multipart/form-data; boundary={BOUNDARY}"))
            .body(Body::from(body))
            .unwrap()
    }

    fn preview_frame(id: &str, image: &[u8]) -> Request<Body> {
        preview_frame_with_client(id, image, CLIENT_ID)
    }

    fn preview_body() -> Value {
        json!({"time_ms": 1000, "points": [{"x": 0.25, "y": 0.5, "label": "include"}, {"x": 0.75, "y": 0.5, "label": "exclude"}]})
    }

    async fn created_job(router: &Router) -> String {
        let (status, created) = send(router, post_json("/video-jobs", create_body())).await;
        assert_eq!(status, StatusCode::CREATED);
        created["job_id"].as_str().unwrap().to_string()
    }

    async fn started_job(router: &Router) -> String {
        let (status, created) = send(router, post_json("/video-jobs", create_body())).await;
        assert_eq!(status, StatusCode::CREATED);
        let id = created["job_id"].as_str().unwrap().to_string();
        let (status, _) = send(router, post_json(&format!("/video-jobs/{id}/start"), start_body())).await;
        assert_eq!(status, StatusCode::ACCEPTED);
        id
    }

    #[tokio::test]
    async fn static_files_are_revalidated_every_time() {
        // 古い JS が使われ続けないよう、静的ファイルには no-cache を付ける
        let response = super::static_files("frontend")
            .oneshot(Request::get("/video.html").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-cache");
    }

    #[tokio::test]
    async fn video_routes_return_503_when_disabled() {
        let router = disabled_router();
        let (status, body) = send(&router, post_json("/video-jobs", json!({}))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body, json!({"code": "VIDEO_CUTOUT_DISABLED"}));

        let id = "6f1c2b9e-0d4a-4c1e-9a57-3f2e8b1d7c60";
        let (status, _) = send(&router, get(&format!("/video-jobs/{id}"))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let (status, _) =
            send(&router, post_json(&format!("/video-jobs/{id}/start"), json!({}))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let (status, _) =
            send(&router, event(id, &json!({}), Some("00".to_string()))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let (status, _) = send(&router, preview_frame(id, &png_bytes(4, 4))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let (status, _) = send(&router, post_json(&format!("/video-jobs/{id}/preview"), preview_body())).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn preview_frame_without_valid_time_ms_is_400() {
        let router = enabled_router();
        let id = created_job(&router).await;
        for query in ["", "?time_ms=abc", "?time_ms=-5"] {
            let mut request = preview_frame(&id, &png_bytes(4, 4));
            *request.uri_mut() = format!("/video-jobs/{id}/preview-frame{query}").parse().unwrap();
            let (status, body) = send(&router, request).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
            assert_eq!(body, json!({"code": "INVALID_PREVIEW_TIME"}), "{query}");
        }
    }

    #[tokio::test]
    async fn start_with_old_points_body_is_400() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let old = json!({"points": [{"x": 0.5, "y": 0.4, "label": "include"}], "background": "green"});
        let (status, body) = send(&router, post_json(&format!("/video-jobs/{id}/start"), old)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "INVALID_REQUEST_BODY"}));
    }

    #[tokio::test]
    async fn missing_or_invalid_client_id_is_400() {
        let router = enabled_router();
        let request = Request::post("/video-jobs")
            .header("content-type", "application/json")
            .body(Body::from(create_body().to_string()))
            .unwrap();
        let (status, body) = send(&router, request).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "MISSING_CLIENT_ID"}));

        let request = Request::get("/video-jobs/6f1c2b9e-0d4a-4c1e-9a57-3f2e8b1d7c60")
            .header("client-id", "not-a-uuid")
            .body(Body::empty())
            .unwrap();
        let (status, body) = send(&router, request).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "MISSING_CLIENT_ID"}));
    }

    #[tokio::test]
    async fn create_start_get_return_documented_shapes() {
        let router = enabled_router();
        let (status, created) = send(&router, post_json("/video-jobs", create_body())).await;
        assert_eq!(status, StatusCode::CREATED);
        assert!(created["job_id"].is_string());
        assert!(created["upload_url"].as_str().unwrap().starts_with("https://fake.r2/"));
        assert_eq!(created["remaining_today"], json!(3));

        let id = created["job_id"].as_str().unwrap();
        let (status, started) =
            send(&router, post_json(&format!("/video-jobs/{id}/start"), start_body())).await;
        assert_eq!(status, StatusCode::ACCEPTED);
        assert_eq!(started, json!({"phase": "queued", "failure_code": null, "remaining_today": 2}));

        let (status, got) = send(&router, get(&format!("/video-jobs/{id}"))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            got,
            json!({
                "phase": "queued", "progress": null, "failure_code": null,
                "quota_refunded": false, "download_url": null, "remaining_today": 2
            })
        );
    }

    #[tokio::test]
    async fn start_rejects_unknown_label_and_background() {
        let router = enabled_router();
        let (_, created) = send(&router, post_json("/video-jobs", create_body())).await;
        let id = created["job_id"].as_str().unwrap();
        let uri = format!("/video-jobs/{id}/start");

        let body = json!({"prompts": [{"time_ms": 1000, "points": [{"x": 0.5, "y": 0.4, "label": "maybe"}]}], "background": "green"});
        let (status, got) = send(&router, post_json(&uri, body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(got, json!({"code": "INVALID_POINTS"}));

        let body = json!({"prompts": [{"time_ms": 1000, "points": [{"x": 0.5, "y": 0.4, "label": "include"}]}], "background": "red"});
        let (status, got) = send(&router, post_json(&uri, body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(got, json!({"code": "INVALID_BACKGROUND"}));

        // 1 つ目のフレームが範囲の開始（1000）でない
        let body = json!({"prompts": [{"time_ms": 2000, "points": [{"x": 0.5, "y": 0.4, "label": "include"}]}], "background": "green"});
        let (status, got) = send(&router, post_json(&uri, body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(got, json!({"code": "INVALID_PROMPTS"}));
    }

    #[tokio::test]
    async fn events_endpoint_rejects_bad_signature_and_mismatched_id() {
        let router = enabled_router();
        let id = started_job(&router).await;
        let body = json!({"job_id": id, "phase": "tracking", "progress": 0.25});

        // 署名なし → 401
        let request = Request::post(format!("/internal/video-jobs/{id}/events"))
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let (status, got) = send(&router, request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(got, json!({"code": "INVALID_SIGNATURE"}));

        // 不正な署名 → 401
        let (status, _) = send(&router, event(&id, &body, Some("ab".repeat(32)))).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        // 正しい署名で別の ID → 400
        let other = "6f1c2b9e-0d4a-4c1e-9a57-3f2e8b1d7c60";
        let (status, got) = send(&router, event(other, &body, None)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(got, json!({"code": "JOB_ID_MISMATCH"}));

        // 正しい → 204、状態が進む
        let (status, got) = send(&router, event(&id, &body, None)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(got, Value::Null);
        let (_, got) = send(&router, get(&format!("/video-jobs/{id}"))).await;
        assert_eq!(got["phase"], json!("tracking"));
        assert_eq!(got["progress"], json!(0.25));
    }

    #[tokio::test]
    async fn failed_job_reports_failure_code() {
        let router = enabled_router();
        let id = started_job(&router).await;
        let body = json!({"job_id": id, "phase": "failed", "code": "subject_not_found"});
        let (status, _) = send(&router, event(&id, &body, None)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let (_, got) = send(&router, get(&format!("/video-jobs/{id}"))).await;
        assert_eq!(got["phase"], json!("failed"));
        assert_eq!(got["failure_code"], json!("subject_not_found"));
        assert_eq!(got["quota_refunded"], json!(true));
        assert_eq!(got["remaining_today"], json!(3));
    }

    #[tokio::test]
    async fn preview_frame_then_preview_returns_png_without_consuming_quota() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let (status, body) = send(&router, preview_frame(&id, &png_bytes(40, 30))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(body, Value::Null);

        let response = router
            .clone()
            .oneshot(post_json(&format!("/video-jobs/{id}/preview"), preview_body()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "image/png");
        assert_eq!(response.headers()["x-object-present"], "true");
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let mask = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).unwrap();
        assert_eq!(mask.color(), image::ColorType::L8);
        let mask = mask.to_luma8();
        assert_eq!(mask.dimensions(), (40, 30));
        assert_eq!(mask.get_pixel(0, 0).0, [255]);
        assert_eq!(mask.get_pixel(39, 0).0, [0]);

        let (_, got) = send(&router, get(&format!("/video-jobs/{id}"))).await;
        assert_eq!(got["phase"], json!("created"));
        assert_eq!(got["remaining_today"], json!(3));
    }

    #[tokio::test]
    async fn preview_without_frame_is_409() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let (status, body) =
            send(&router, post_json(&format!("/video-jobs/{id}/preview"), preview_body())).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body, json!({"code": "PREVIEW_FRAME_NOT_FOUND"}));
    }

    #[tokio::test]
    async fn preview_after_start_is_409_invalid_state() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let (status, _) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _) = send(&router, post_json(&format!("/video-jobs/{id}/start"), start_body())).await;
        assert_eq!(status, StatusCode::ACCEPTED);

        let (status, body) =
            send(&router, post_json(&format!("/video-jobs/{id}/preview"), preview_body())).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body, json!({"code": "VIDEO_JOB_INVALID_STATE"}));
        let (status, body) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body, json!({"code": "VIDEO_JOB_INVALID_STATE"}));
    }

    #[tokio::test]
    async fn preview_of_other_clients_job_is_404() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let (status, _) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let other = "99999999-2222-4333-8444-555555555555";
        let (status, body) = send(&router, preview_frame_with_client(&id, &png_bytes(8, 8), other)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body, json!({"code": "VIDEO_JOB_NOT_FOUND"}));
        let request = Request::post(format!("/video-jobs/{id}/preview"))
            .header("client-id", other)
            .header("content-type", "application/json")
            .body(Body::from(preview_body().to_string()))
            .unwrap();
        let (status, body) = send(&router, request).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body, json!({"code": "VIDEO_JOB_NOT_FOUND"}));
    }

    #[tokio::test]
    async fn preview_rejects_zero_or_too_many_points() {
        let router = enabled_router();
        let id = created_job(&router).await;
        let (status, _) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let uri = format!("/video-jobs/{id}/preview");
        let nine: Vec<Value> = (0..9).map(|_| json!({"x": 0.5, "y": 0.5, "label": "include"})).collect();
        for body in [json!({"time_ms": 1000, "points": []}), json!({"time_ms": 1000, "points": nine})] {
            let (status, got) = send(&router, post_json(&uri, body)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(got, json!({"code": "INVALID_POINTS"}));
        }
    }

    #[tokio::test]
    async fn preview_frame_rejects_too_large_images() {
        let router = enabled_router();
        let id = created_job(&router).await;
        // 長辺が 2000px を超える
        let (status, body) = send(&router, preview_frame(&id, &png_bytes(2001, 4))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "INVALID_PREVIEW_IMAGE"}));
        // 本文が 10MB を超える
        let huge = vec![0u8; 10 * 1024 * 1024 + 1];
        let (status, body) = send(&router, preview_frame(&id, &huge)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "INVALID_PREVIEW_IMAGE"}));
        // 画像ではない
        let (status, body) = send(&router, preview_frame(&id, b"hello")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body, json!({"code": "INVALID_PREVIEW_IMAGE"}));
    }

    #[tokio::test]
    async fn preview_frame_accepts_a_few_megabytes() {
        // axum の既定の本文の上限（2MB）より大きい正しい画像が通る（ルートの 10MB の上限が効いている）
        let router = enabled_router();
        let id = created_job(&router).await;
        let mut state: u32 = 12345;
        let noise = image::RgbImage::from_fn(1200, 1200, |_, _| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let b = (state >> 8).to_le_bytes();
            image::Rgb([b[0], b[1], b[2]])
        });
        let mut png = Vec::new();
        noise
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        assert!((3 * 1024 * 1024..=5 * 1024 * 1024).contains(&png.len()), "{}", png.len());
        let (status, _) = send(&router, preview_frame(&id, &png)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn preview_frame_is_503_when_encodes_are_busy() {
        let video = Arc::new(enabled_app());
        let router = router_for_shared(video.clone());
        let id = created_job(&router).await;
        let held: Vec<_> = (0..crate::composition::video_wiring::MAX_CONCURRENT_PREVIEW_ENCODES)
            .map(|_| video.try_acquire_preview_encode().unwrap())
            .collect();
        let (status, body) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body, json!({"code": "PREVIEW_BUSY"}));
        // 空けば通る
        drop(held);
        let (status, _) = send(&router, preview_frame(&id, &png_bytes(8, 8))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }
}

#[cfg(test)]
mod admin_routes_test {
    use std::sync::{Arc, Mutex};

    use axum::{
        Router,
        body::Body,
        http::{Request, StatusCode, header::{COOKIE, SET_COOKIE}},
        middleware::from_fn_with_state,
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::{admin_routes, experiment_routes, visit_routes};
    use crate::{
        analytics::{
            experiment_tracking::{event::ExperimentEvent, experiment_recorder::ExperimentRecorder},
            visit_tracking::{event::VisitEvent, visit_recorder::VisitRecorder},
        },
        presentation::{admin::AdminGate, middleware::admin_access::mark_admin},
    };

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const ID: &str = "11111111-2222-4333-8444-555555555555";

    #[derive(Default)]
    struct Recorded {
        visits: Mutex<Vec<VisitEvent>>,
        experiments: Mutex<Vec<ExperimentEvent>>,
    }

    impl VisitRecorder for Recorded {
        fn record(&self, event: VisitEvent) {
            self.visits.lock().unwrap().push(event);
        }
    }

    impl ExperimentRecorder for Recorded {
        fn record(&self, event: ExperimentEvent) {
            self.experiments.lock().unwrap().push(event);
        }
    }

    /// `route` と同じ組み方（計測と管理者のルートを merge し、一番外側に `mark_admin`）。
    /// `route` そのものは SAM2 のモデルが要るので、モデルの要らない部分だけで組む。
    fn router(token: Option<&str>) -> (Router, Arc<Recorded>) {
        let recorded = Arc::new(Recorded::default());
        let gate = Arc::new(AdminGate::from_token(token).0);
        let router = visit_routes(recorded.clone())
            .merge(experiment_routes(recorded.clone()))
            .merge(admin_routes(gate.clone()))
            .layer(from_fn_with_state(gate, mark_admin));
        (router, recorded)
    }

    async fn send(router: &Router, request: Request<Body>) -> (StatusCode, Option<String>, Value) {
        let response = router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let cookie = response
            .headers()
            .get(SET_COOKIE)
            .map(|value| value.to_str().unwrap().to_string());
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, cookie, body)
    }

    fn login(token: &str) -> Request<Body> {
        Request::post("/admin/session")
            .header("content-type", "application/json")
            .body(Body::from(json!({"token": token}).to_string()))
            .unwrap()
    }

    fn track(path: &str, body: Value, cookie: Option<&str>) -> Request<Body> {
        let mut request = Request::post(path)
            .header("content-type", "application/json")
            .header("client-id", ID);
        if let Some(cookie) = cookie {
            request = request.header(COOKIE, cookie);
        }
        request.body(Body::from(body.to_string())).unwrap()
    }

    fn visit(cookie: Option<&str>) -> Request<Body> {
        track("/track-visit", json!({"utm_source": "youtube", "landing_path": "/"}), cookie)
    }

    fn experiment(cookie: Option<&str>) -> Request<Body> {
        track(
            "/track-experiment",
            json!({"experiment": "try-button", "variant": "b", "event": "exposure"}),
            cookie,
        )
    }

    /// `Set-Cookie` から `名前=値` の部分だけを取り出す（ブラウザが次から送る形）。
    fn cookie_pair(set_cookie: &str) -> String {
        set_cookie.split(';').next().unwrap().to_string()
    }

    #[tokio::test]
    async fn admin_browser_is_not_recorded_and_others_are() {
        let (router, recorded) = router(Some(TOKEN));
        let (status, set_cookie, _) = send(&router, login(TOKEN)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let cookie = cookie_pair(&set_cookie.unwrap());

        // 管理者: 204 は返すが記録しない
        let (status, _, _) = send(&router, visit(Some(&cookie))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _, _) = send(&router, experiment(Some(&cookie))).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(recorded.visits.lock().unwrap().is_empty());
        assert!(recorded.experiments.lock().unwrap().is_empty());

        // ふつうの人（クッキー無し・偽のクッキー）は記録する
        send(&router, visit(None)).await;
        send(&router, experiment(Some("gb_admin=deadbeef"))).await;
        assert_eq!(recorded.visits.lock().unwrap().len(), 1);
        assert_eq!(recorded.experiments.lock().unwrap().len(), 1);
    }

    /// `route` では `track_usage` が内側、`mark_admin` が外側。内側のミドルウェアにも印が届くことを確かめる
    /// （`track_usage` そのものは `App` = SAM2 のモデルが要るので、同じ判定 `should_record` を使う代わりのもので試す）。
    #[tokio::test]
    async fn inner_middleware_like_track_usage_sees_the_admin_mark() {
        use axum::{extract::Request as AxumRequest, middleware::{Next, from_fn}, routing::post};
        use std::sync::atomic::{AtomicUsize, Ordering};

        use crate::presentation::middleware::admin_access::should_record;

        static RECORDED: AtomicUsize = AtomicUsize::new(0);
        async fn count_like_track_usage(request: AxumRequest, next: Next) -> axum::response::Response {
            if should_record(request.extensions()) {
                RECORDED.fetch_add(1, Ordering::SeqCst);
            }
            next.run(request).await
        }

        let gate = Arc::new(AdminGate::from_token(Some(TOKEN)).0);
        let router = Router::new()
            .route("/segment", post(|| async { StatusCode::OK }))
            .layer(from_fn(count_like_track_usage))
            .merge(admin_routes(gate.clone()))
            .layer(from_fn_with_state(gate, mark_admin));

        let (_, set_cookie, _) = send(&router, login(TOKEN)).await;
        let cookie = cookie_pair(&set_cookie.unwrap());
        let segment = |cookie: Option<&str>| {
            let mut request = Request::post("/segment");
            if let Some(cookie) = cookie {
                request = request.header(COOKIE, cookie);
            }
            request.body(Body::empty()).unwrap()
        };
        send(&router, segment(Some(&cookie))).await;
        assert_eq!(RECORDED.load(Ordering::SeqCst), 0);
        send(&router, segment(None)).await;
        assert_eq!(RECORDED.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn session_reports_state() {
        let (router, _) = router(Some(TOKEN));
        let (_, set_cookie, _) = send(&router, login(TOKEN)).await;
        let cookie = cookie_pair(&set_cookie.unwrap());

        let get = |cookie: Option<&str>| {
            let mut request = Request::get("/admin/session");
            if let Some(cookie) = cookie {
                request = request.header(COOKIE, cookie);
            }
            request.body(Body::empty()).unwrap()
        };
        let (_, _, body) = send(&router, get(None)).await;
        assert_eq!(body, json!({"enabled": true, "admin": false}));
        let (_, _, body) = send(&router, get(Some(&cookie))).await;
        assert_eq!(body, json!({"enabled": true, "admin": true}));
    }

    #[tokio::test]
    async fn wrong_token_is_401_without_cookie() {
        let (router, _) = router(Some(TOKEN));
        for token in ["wrong", "", "0123456789abcdef0123456789abcdeX"] {
            let (status, set_cookie, body) = send(&router, login(token)).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{token}");
            assert_eq!(set_cookie, None);
            assert_eq!(body, json!({"code": "INVALID_ADMIN_TOKEN"}));
        }
        let broken = Request::post("/admin/session").body(Body::from("not json")).unwrap();
        let (status, set_cookie, _) = send(&router, broken).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(set_cookie, None);
    }

    #[tokio::test]
    async fn without_admin_token_everyone_is_recorded() {
        let (router, recorded) = router(None);
        let (status, _, body) = send(&router, login(TOKEN)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body, json!({"code": "ADMIN_DISABLED"}));

        // 有効なときに作ったクッキーを持っていても、無効なら記録する
        let (enabled, _) = AdminGate::from_token(Some(TOKEN));
        let cookie = format!("gb_admin={}", enabled.cookie_value_for(TOKEN).unwrap());
        send(&router, visit(Some(&cookie))).await;
        assert_eq!(recorded.visits.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn logout_clears_cookie() {
        let (router, _) = router(Some(TOKEN));
        let request = Request::delete("/admin/session").body(Body::empty()).unwrap();
        let (status, set_cookie, _) = send(&router, request).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(set_cookie.unwrap().contains("Max-Age=0"));
    }

    #[tokio::test]
    async fn admin_page_is_html_and_not_indexed_or_cached() {
        let (router, _) = router(Some(TOKEN));
        let response = router
            .oneshot(Request::get("/admin").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers()["content-type"].to_str().unwrap().starts_with("text/html"));
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.headers()["x-robots-tag"], "noindex, nofollow");
    }
}
