//! A/B テストの記録（experiment_events テーブル）。お試し画像の使われ方（`frontend/js/try-usage.js`）もここに記録する。
//!
//! 流れ: フロント（`frontend/js/experiment.js`）が `POST /track-experiment` に `{experiment, variant, event}` を送る
//! → `api::handler::analytics::track_experiment` が `ExperimentEvent` に整える
//! → `ExperimentRecorder::record`（非ブロッキング）→ バックグラウンドタスクが DB に INSERT。
//! 仕組みは流入元の記録（`visit_tracking`）と同じ。集計は `scripts/experiment_report_{postgres,sqlite}.sql`、
//! テストの決め方は `docs/ab-tests.md`。

pub mod event;
pub mod experiment_recorder;
pub mod recorder;
