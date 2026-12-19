-- A/B テストの出来事（トップを開いた・お試しボタンを押した・自分の写真をアップロードした など）。
-- client_id は usage_records.client_id / visit_records.client_id と同じ UUID の TEXT。集計は scripts/experiment_report_sqlite.sql。
CREATE TABLE IF NOT EXISTS experiment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL,
    experiment TEXT NOT NULL,
    variant TEXT NOT NULL,
    event TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_experiment_events_experiment_created_at ON experiment_events (experiment, created_at);
