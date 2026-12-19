//! `ExperimentRecorder` の実装。`ChannelVisitRecorder`（`visit_tracking/recorder.rs`）と同じ仕組み:
//! 容量 1024 の mpsc チャネルと、受信して INSERT し続ける tokio タスクを作る。
//! `record()` は `try_send` するだけなので、DB が遅くてもレスポンスは遅れない（満杯なら eprintln して捨てる）。
//! `new()` 内で `tokio::spawn` するため、tokio ランタイム内で呼ぶこと。

use std::future::Future;

use sqlx::{PgPool, SqlitePool};
use tokio::sync::mpsc::{self, Sender};

use crate::analytics::experiment_tracking::{
    event::ExperimentEvent, experiment_recorder::ExperimentRecorder,
};

const CHANNEL_CAPACITY: usize = 1024;

pub struct ChannelExperimentRecorder {
    sender: Sender<ExperimentEvent>,
}

impl ExperimentRecorder for ChannelExperimentRecorder {
    fn record(&self, event: ExperimentEvent) {
        if let Err(e) = self.sender.try_send(event) {
            eprintln!("{:?}", e);
        }
    }
}

impl ChannelExperimentRecorder {
    fn spawn<F, Fut>(insert: F) -> Self
    where
        F: Fn(ExperimentEvent) -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), sqlx::Error>> + Send,
    {
        let (tx, mut rx) = mpsc::channel::<ExperimentEvent>(CHANNEL_CAPACITY);
        tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                if let Err(e) = insert(event).await {
                    eprintln!("{}", e);
                }
            }
        });
        Self { sender: tx }
    }

    pub fn sqlite(pool: SqlitePool) -> Self {
        Self::spawn(move |event| {
            let pool = pool.clone();
            async move {
                sqlx::query(
                    "INSERT INTO experiment_events (client_id, experiment, variant, event) VALUES (?, ?, ?, ?)",
                )
                .bind(event.client_id().to_string())
                .bind(event.experiment())
                .bind(event.variant().as_str())
                .bind(event.kind().as_str())
                .execute(&pool)
                .await
                .map(|_| ())
            }
        })
    }

    pub fn postgres(pool: PgPool) -> Self {
        Self::spawn(move |event| {
            let pool = pool.clone();
            async move {
                sqlx::query(
                    "INSERT INTO experiment_events (client_id, experiment, variant, event) VALUES ($1, $2, $3, $4)",
                )
                .bind(event.client_id().to_string())
                .bind(event.experiment())
                .bind(event.variant().as_str())
                .bind(event.kind().as_str())
                .execute(&pool)
                .await
                .map(|_| ())
            }
        })
    }
}

#[cfg(test)]
mod experiment_recorder_test {
    use std::time::Duration;

    use sqlx::sqlite::SqlitePoolOptions;
    use uuid::Uuid;

    use super::ChannelExperimentRecorder;
    use crate::analytics::experiment_tracking::{
        event::ExperimentEvent, experiment_recorder::ExperimentRecorder,
    };

    type Row = (String, String, String, String);

    #[tokio::test]
    async fn sqlite_recorder_inserts_an_event() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations/sqlite").run(&pool).await.unwrap();
        let recorder = ChannelExperimentRecorder::sqlite(pool.clone());
        let id = Uuid::new_v4();

        recorder.record(
            ExperimentEvent::new(Some(id), Some("try-button"), Some("b"), Some("try_click")).unwrap(),
        );

        // INSERT は別タスクなので、入るまで最大 1 秒待つ
        let mut rows: Vec<Row> = Vec::new();
        for _ in 0..100 {
            rows = sqlx::query_as("SELECT client_id, experiment, variant, event FROM experiment_events")
                .fetch_all(&pool)
                .await
                .unwrap();
            if !rows.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(rows, vec![(id.to_string(), "try-button".into(), "b".into(), "try_click".into())]);
    }

    /// 手動で実行する: 空の PostgreSQL を用意して
    /// `TEST_DATABASE_URL_POSTGRES=postgres://... cargo test postgres_experiment_recorder -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn postgres_experiment_recorder_inserts_an_event() {
        let url = std::env::var("TEST_DATABASE_URL_POSTGRES")
            .expect("TEST_DATABASE_URL_POSTGRES に空の PostgreSQL を指定して実行すること");
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(1).connect(&url).await.unwrap();
        sqlx::migrate!("./migrations/postgres").run(&pool).await.unwrap();
        let recorder = ChannelExperimentRecorder::postgres(pool.clone());
        let id = Uuid::new_v4();

        recorder.record(
            ExperimentEvent::new(Some(id), Some("try-button"), Some("a"), Some("own_upload")).unwrap(),
        );

        let mut rows: Vec<Row> = Vec::new();
        for _ in 0..100 {
            rows = sqlx::query_as(
                "SELECT client_id, experiment, variant, event FROM experiment_events WHERE client_id = $1",
            )
            .bind(id.to_string())
            .fetch_all(&pool)
            .await
            .unwrap();
            if !rows.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(rows, vec![(id.to_string(), "try-button".into(), "a".into(), "own_upload".into())]);
    }
}
