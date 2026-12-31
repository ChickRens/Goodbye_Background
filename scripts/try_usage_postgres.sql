-- お試し画像がどのくらい使われたか（PostgreSQL。本番用）。読むだけで、何も変えない。
-- このまま DB の SQL の画面に貼って実行できる。psql なら: psql "$DATABASE_URL_POSTGRES" -f scripts/try_usage_postgres.sql
-- 始まりの日時（JST）は、下の '2026-12-31 00:00+09' を焼き物の写真を公開した日時に書き換える（docs/ab-tests.md「お試し画像の使われ方」）。
-- people = 人数（ブラウザごとに 1 人）、times = 回数。
SELECT
    k.label AS what,
    COUNT(DISTINCT e.client_id) AS people,
    COUNT(e.client_id) AS times,
    TO_CHAR(MAX(e.created_at) AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') AS last_jst
FROM (VALUES
    (1, 'exposure',   'トップを開いた'),
    (2, 'try_click',  'お試しボタンを押した'),
    (3, 'try_upload', 'お試しの写真が開いた'),
    (4, 'try_save',   'お試しの写真を保存した'),
    (5, 'own_upload', '自分の写真を選んだ')
) AS k(ord, event, label)
LEFT JOIN experiment_events e
    ON e.event = k.event
   AND e.experiment = 'try-button'
   AND e.created_at >= TIMESTAMPTZ '2026-12-31 00:00+09'
GROUP BY k.ord, k.label
ORDER BY k.ord;
