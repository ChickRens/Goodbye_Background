-- A/B テストの結果（SQLite。開発用）。本番は scripts/experiment_report_postgres.sql。数え方・読み方は同じなのでそちらと docs/ab-tests.md を参照。
-- 実行例: sqlite3 database/usage.db < scripts/experiment_report_sqlite.sql
-- テスト名は params の 'try-button' を書き換える。z の計算に sqrt を使うので、SQLite 3.35 以上（数学関数入り）が要る。

-- 1. 側ごとの人数と割合
WITH params AS (SELECT 'try-button' AS experiment),
events AS (
    SELECT * FROM experiment_events WHERE experiment = (SELECT experiment FROM params)
),
mixed AS (
    SELECT client_id FROM events GROUP BY client_id HAVING COUNT(DISTINCT variant) > 1
),
exposed AS (
    SELECT client_id, MIN(variant) AS variant, MIN(created_at) AS first_seen, datetime(MIN(created_at), '+24 hours') AS until
    FROM events
    WHERE event = 'exposure' AND client_id NOT IN (SELECT client_id FROM mixed)
    GROUP BY client_id
),
per_client AS (
    SELECT
        x.variant,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'own_upload'
                AND e.created_at >= x.first_seen AND e.created_at < x.until) AS own_upload,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'try_click'
                AND e.created_at >= x.first_seen AND e.created_at < x.until) AS try_click,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'try_upload'
                AND e.created_at >= x.first_seen AND e.created_at < x.until) AS try_upload,
        EXISTS (SELECT 1 FROM usage_records u WHERE u.client_id = x.client_id AND u.operation = 'save' AND u.status = 'success'
                AND u.created_at >= x.first_seen AND u.created_at < x.until) AS saved
    FROM exposed x
)
SELECT
    variant,
    COUNT(*) AS visitors,
    SUM(own_upload) AS own_upload,
    ROUND(100.0 * SUM(own_upload) / COUNT(*), 1) AS own_upload_pct,
    SUM(try_click) AS try_click,
    SUM(try_upload) AS try_upload,
    SUM(saved) AS saved,
    ROUND(100.0 * SUM(saved) / COUNT(*), 1) AS saved_pct
FROM per_client
GROUP BY variant
ORDER BY variant;

-- 2. 判定: 自分の写真をアップロードした人の割合の差（B − A）と z（|z| >= 1.96 で 5% 水準）
WITH params AS (SELECT 'try-button' AS experiment),
events AS (
    SELECT * FROM experiment_events WHERE experiment = (SELECT experiment FROM params)
),
mixed AS (
    SELECT client_id FROM events GROUP BY client_id HAVING COUNT(DISTINCT variant) > 1
),
exposed AS (
    SELECT client_id, MIN(variant) AS variant, MIN(created_at) AS first_seen, datetime(MIN(created_at), '+24 hours') AS until
    FROM events
    WHERE event = 'exposure' AND client_id NOT IN (SELECT client_id FROM mixed)
    GROUP BY client_id
),
per_variant AS (
    SELECT
        x.variant,
        1.0 * COUNT(*) AS n,
        1.0 * SUM(EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'own_upload'
                AND e.created_at >= x.first_seen AND e.created_at < x.until)) AS k
    FROM exposed x
    GROUP BY x.variant
),
ab AS (
    SELECT
        MAX(CASE WHEN variant = 'a' THEN n END) AS n_a, MAX(CASE WHEN variant = 'a' THEN k END) AS k_a,
        MAX(CASE WHEN variant = 'b' THEN n END) AS n_b, MAX(CASE WHEN variant = 'b' THEN k END) AS k_b
    FROM per_variant
)
SELECT
    CAST(n_a AS INTEGER) AS visitors_a,
    CAST(n_b AS INTEGER) AS visitors_b,
    ROUND(100 * k_a / n_a, 1) AS pct_a,
    ROUND(100 * k_b / n_b, 1) AS pct_b,
    ROUND(100 * (k_b / n_b - k_a / n_a), 1) AS diff_pct_points,
    ROUND((k_b / n_b - k_a / n_a)
        / NULLIF(sqrt(((k_a + k_b) / (n_a + n_b)) * (1 - (k_a + k_b) / (n_a + n_b)) * (1 / n_a + 1 / n_b)), 0), 2) AS z
FROM ab;
