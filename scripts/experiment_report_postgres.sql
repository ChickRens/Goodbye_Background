-- A/B テストの結果（PostgreSQL。本番用）。experiment_events は /track-experiment が記録する（src/analytics/experiment_tracking/）。
-- 実行例: psql "$DATABASE_URL_POSTGRES" -v experiment=try-button -f scripts/experiment_report_postgres.sql
-- 読み方と、いつ止めていつ決めるかは docs/ab-tests.md。
--
-- 数え方（今のテスト try-button）:
--   - 1 人 = 1 client_id。その人が初めてトップを開いた時（最初の exposure）から 24 時間を見る
--   - 主な指標: 24 時間以内に自分の写真のアップロードが 1 枚でも成功した人の割合（own_upload。お試し画像は数えない。
--     app.html で直接選んだ写真も数える）
--   - 補助: お試しボタンを押した人・お試し画像をアップロードできた人（B だけ）、画像を保存した人（usage_records の save。
--     お試し画像の保存も入る）
--   - 両方の側に記録がある人（client_id が同じで variant が違う。普通は起きない）は外す

-- 1. 側ごとの人数と割合
WITH events AS (
    SELECT * FROM experiment_events WHERE experiment = :'experiment'
),
mixed AS (
    SELECT client_id FROM events GROUP BY client_id HAVING COUNT(DISTINCT variant) > 1
),
exposed AS (
    SELECT client_id, MIN(variant) AS variant, MIN(created_at) AS first_seen
    FROM events
    WHERE event = 'exposure' AND client_id NOT IN (SELECT client_id FROM mixed)
    GROUP BY client_id
),
per_client AS (
    SELECT
        x.variant,
        x.client_id,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'own_upload'
                AND e.created_at >= x.first_seen AND e.created_at < x.first_seen + INTERVAL '24 hours') AS own_upload,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'try_click'
                AND e.created_at >= x.first_seen AND e.created_at < x.first_seen + INTERVAL '24 hours') AS try_click,
        EXISTS (SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'try_upload'
                AND e.created_at >= x.first_seen AND e.created_at < x.first_seen + INTERVAL '24 hours') AS try_upload,
        EXISTS (SELECT 1 FROM usage_records u WHERE u.client_id = x.client_id AND u.operation = 'save' AND u.status = 'success'
                AND u.created_at >= x.first_seen AND u.created_at < x.first_seen + INTERVAL '24 hours') AS saved
    FROM exposed x
)
SELECT
    variant,
    COUNT(*) AS visitors,
    COUNT(*) FILTER (WHERE own_upload) AS own_upload,
    ROUND(100.0 * COUNT(*) FILTER (WHERE own_upload) / NULLIF(COUNT(*), 0), 1) AS own_upload_pct,
    COUNT(*) FILTER (WHERE try_click) AS try_click,
    COUNT(*) FILTER (WHERE try_upload) AS try_upload,
    COUNT(*) FILTER (WHERE saved) AS saved,
    ROUND(100.0 * COUNT(*) FILTER (WHERE saved) / NULLIF(COUNT(*), 0), 1) AS saved_pct
FROM per_client
GROUP BY variant
ORDER BY variant;

-- 2. 判定: 自分の写真をアップロードした人の割合の差（B − A）と、その差が偶然で出る見込み（2 つの割合の z 検定）。
--    |z| >= 1.96 なら「偶然とは言いにくい」（5% 水準）。ただし決めるのは、前もって決めた人数に両方が届いてから（docs/ab-tests.md）
WITH events AS (
    SELECT * FROM experiment_events WHERE experiment = :'experiment'
),
mixed AS (
    SELECT client_id FROM events GROUP BY client_id HAVING COUNT(DISTINCT variant) > 1
),
exposed AS (
    SELECT client_id, MIN(variant) AS variant, MIN(created_at) AS first_seen
    FROM events
    WHERE event = 'exposure' AND client_id NOT IN (SELECT client_id FROM mixed)
    GROUP BY client_id
),
per_variant AS (
    SELECT
        x.variant,
        COUNT(*)::float AS n,
        COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM events e WHERE e.client_id = x.client_id AND e.event = 'own_upload'
              AND e.created_at >= x.first_seen AND e.created_at < x.first_seen + INTERVAL '24 hours'
        ))::float AS k
    FROM exposed x
    GROUP BY x.variant
),
ab AS (
    SELECT
        MAX(n) FILTER (WHERE variant = 'a') AS n_a, MAX(k) FILTER (WHERE variant = 'a') AS k_a,
        MAX(n) FILTER (WHERE variant = 'b') AS n_b, MAX(k) FILTER (WHERE variant = 'b') AS k_b
    FROM per_variant
)
SELECT
    n_a::int AS visitors_a,
    n_b::int AS visitors_b,
    ROUND((100 * k_a / n_a)::numeric, 1) AS pct_a,
    ROUND((100 * k_b / n_b)::numeric, 1) AS pct_b,
    ROUND((100 * (k_b / n_b - k_a / n_a))::numeric, 1) AS diff_pct_points,
    ROUND(((k_b / n_b - k_a / n_a)
        / NULLIF(SQRT(((k_a + k_b) / (n_a + n_b)) * (1 - (k_a + k_b) / (n_a + n_b)) * (1 / n_a + 1 / n_b)), 0))::numeric, 2) AS z
FROM ab;
