//! 管理者のエンドポイント（`presentation::admin`）。管理者として入ったブラウザの使った分は DB に記録しない。
//!
//! | パス | ハンドラ | 入力 | 出力 |
//! |---|---|---|---|
//! | `GET /admin` | `admin_page` | なし | HTML（合言葉を入れるページ。検索に載せない・キャッシュしない） |
//! | `GET /admin/session` | `get_admin_session` | なし | `{enabled, admin}` |
//! | `POST /admin/session` | `start_admin_session` | `{token}` | 204 + クッキー / 401 `INVALID_ADMIN_TOKEN` / 404 `ADMIN_DISABLED` |
//! | `DELETE /admin/session` | `end_admin_session` | なし | 204 + クッキーを消す |
//!
//! `App`（SAM2 のモデル）を使わないので、`State<Arc<AdminGate>>` を直接使う（`analytics` のハンドラと同じ理由）。

pub mod page;
pub mod session;
