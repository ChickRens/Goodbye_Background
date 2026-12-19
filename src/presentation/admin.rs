//! 管理者（オーナー・開発中の Claude）のアクセスを見分ける。管理者の使った分は DB に記録しない。
//!
//! 見分け方: 環境変数 `ADMIN_TOKEN`（合言葉。32 文字以上）を知っている人が `/admin` のページで一度入力すると、
//! サーバーが HttpOnly のクッキー `gb_admin` を付ける。以後そのブラウザからのリクエストは全て管理者として扱う。
//!
//! - クッキーの中身は `hex(HMAC-SHA256(ADMIN_TOKEN, COOKIE_MESSAGE))`。合言葉そのものはクッキーに入れない。
//!   合言葉を変えると、それまでのクッキーは全て無効になる（端末ごとに入り直す）
//! - 比較は `Mac::verify_slice`（定数時間）
//! - `ADMIN_TOKEN` が無い・32 文字未満なら管理者の仕組みは無効（誰も管理者にならない。記録はこれまで通り）
//! - 管理者かどうかは `middleware::admin_access::mark_admin` がリクエストに `AdminAccess` を付けて後ろへ伝える。
//!   記録する側（`track_usage`・`/track-visit`・`/track-experiment`）はそれを見て記録を飛ばす
//! - 動画の回数制限（`video_quota_usage`）は記録ではなく制限なので、管理者でも数える（Modal の費用の歯止め）

use axum::http::{HeaderMap, header::COOKIE};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

/// 管理者のクッキーの名前。
pub const ADMIN_COOKIE: &str = "gb_admin";
/// 合言葉の最短の長さ。短い合言葉は総当たりで当てられるので、これより短ければ仕組みごと無効にする。
pub const MIN_TOKEN_LEN: usize = 32;
/// クッキーの有効期間（秒）。1 年。消えたら `/admin` で入り直す。
pub const COOKIE_MAX_AGE_S: u64 = 365 * 24 * 60 * 60;
/// クッキーの中身を作るときに HMAC にかける決まった文字列（版を上げれば全てのクッキーを無効にできる）。
const COOKIE_MESSAGE: &[u8] = b"goodbye-background-admin-cookie-v1";

type HmacSha256 = Hmac<Sha256>;

/// 管理者であることを示すリクエスト拡張（`mark_admin` が付ける）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdminAccess;

/// 管理者の見分け役。合言葉から作った「正しいクッキーの中身」だけを持つ（合言葉そのものは持たない）。
pub struct AdminGate {
    expected: Option<Vec<u8>>,
}

/// `AdminGate::from_token` の結果（起動ログに出すため）。
#[derive(Debug, PartialEq, Eq)]
pub enum AdminSetup {
    Enabled,
    /// `ADMIN_TOKEN` が無い・空
    Missing,
    /// 短すぎて無効にした
    TooShort,
}

fn mac_for(token: &[u8]) -> HmacSha256 {
    let mut mac = HmacSha256::new_from_slice(token).expect("HMAC は任意長の鍵を受け付ける");
    mac.update(COOKIE_MESSAGE);
    mac
}

impl AdminGate {
    /// 環境変数 `ADMIN_TOKEN` から作る。
    pub fn from_env() -> (Self, AdminSetup) {
        Self::from_token(std::env::var("ADMIN_TOKEN").ok().as_deref())
    }

    pub fn from_token(token: Option<&str>) -> (Self, AdminSetup) {
        let token = token.map(str::trim).unwrap_or("");
        if token.is_empty() {
            return (Self { expected: None }, AdminSetup::Missing);
        }
        if token.chars().count() < MIN_TOKEN_LEN {
            return (Self { expected: None }, AdminSetup::TooShort);
        }
        let expected = mac_for(token.as_bytes()).finalize().into_bytes().to_vec();
        (
            Self {
                expected: Some(expected),
            },
            AdminSetup::Enabled,
        )
    }

    /// 管理者の仕組みが有効か（`ADMIN_TOKEN` が正しく設定されているか）。
    pub fn is_enabled(&self) -> bool {
        self.expected.is_some()
    }

    /// 入力された合言葉が正しければ、付けるクッキーの中身（16 進）を返す。
    pub fn cookie_value_for(&self, token: &str) -> Option<String> {
        let expected = self.expected.as_ref()?;
        mac_for(token.trim().as_bytes())
            .verify_slice(expected)
            .ok()?;
        Some(hex::encode(expected))
    }

    /// リクエストのクッキーに正しい `gb_admin` があるか。
    pub fn is_admin(&self, headers: &HeaderMap) -> bool {
        let Some(expected) = self.expected.as_ref() else {
            return false;
        };
        cookie_values(headers, ADMIN_COOKIE).any(|value| {
            hex::decode(value)
                .map(|bytes| constant_time_eq(&bytes, expected))
                .unwrap_or(false)
        })
    }
}

/// 管理者のクッキーを付ける `Set-Cookie` の値。
/// `Secure` なので http では付かない（ブラウザは http://localhost だけは例外として受け付ける）。
pub fn set_cookie_header(value: &str) -> String {
    format!(
        "{ADMIN_COOKIE}={value}; Path=/; Max-Age={COOKIE_MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict"
    )
}

/// 管理者のクッキーを消す `Set-Cookie` の値。
pub fn clear_cookie_header() -> String {
    format!("{ADMIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict")
}

/// `Cookie` ヘッダー（複数行もありうる）から、名前が `name` の値を全て取り出す。
fn cookie_values<'a>(headers: &'a HeaderMap, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(move |pair| {
            let (key, value) = pair.trim().split_once('=')?;
            (key.trim() == name).then(|| value.trim())
        })
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod admin_test {
    use axum::http::HeaderValue;

    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn headers_with_cookie(cookie: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(COOKIE, HeaderValue::from_str(cookie).unwrap());
        headers
    }

    #[test]
    fn missing_or_short_token_disables_admin() {
        assert_eq!(AdminGate::from_token(None).1, AdminSetup::Missing);
        assert_eq!(AdminGate::from_token(Some("  ")).1, AdminSetup::Missing);
        let (gate, setup) = AdminGate::from_token(Some("short-password"));
        assert_eq!(setup, AdminSetup::TooShort);
        assert!(!gate.is_enabled());
        assert_eq!(gate.cookie_value_for("short-password"), None);
    }

    #[test]
    fn right_token_gives_a_cookie_that_marks_admin() {
        let (gate, setup) = AdminGate::from_token(Some(TOKEN));
        assert_eq!(setup, AdminSetup::Enabled);
        let value = gate.cookie_value_for(TOKEN).unwrap();
        // 合言葉そのものはクッキーに入らない
        assert!(!value.contains(TOKEN));
        assert!(gate.is_admin(&headers_with_cookie(&format!(
            "theme=dark; {ADMIN_COOKIE}={value}"
        ))));
    }

    #[test]
    fn wrong_token_gives_nothing() {
        let (gate, _) = AdminGate::from_token(Some(TOKEN));
        assert_eq!(
            gate.cookie_value_for("0123456789abcdef0123456789abcdeX"),
            None
        );
        assert_eq!(gate.cookie_value_for(""), None);
    }

    #[test]
    fn missing_or_forged_cookie_is_not_admin() {
        let (gate, _) = AdminGate::from_token(Some(TOKEN));
        assert!(!gate.is_admin(&HeaderMap::new()));
        assert!(!gate.is_admin(&headers_with_cookie(&format!("{ADMIN_COOKIE}=1"))));
        assert!(!gate.is_admin(&headers_with_cookie(&format!("{ADMIN_COOKIE}={TOKEN}"))));
        assert!(!gate.is_admin(&headers_with_cookie(&format!(
            "{ADMIN_COOKIE}={}",
            "00".repeat(32)
        ))));
        // 別の合言葉で作ったクッキーは通らない（合言葉を変えると古いクッキーは無効）
        let (other, _) = AdminGate::from_token(Some("ffffffffffffffffffffffffffffffff"));
        let old = other
            .cookie_value_for("ffffffffffffffffffffffffffffffff")
            .unwrap();
        assert!(!gate.is_admin(&headers_with_cookie(&format!("{ADMIN_COOKIE}={old}"))));
    }

    #[test]
    fn disabled_gate_never_marks_admin() {
        let (enabled, _) = AdminGate::from_token(Some(TOKEN));
        let value = enabled.cookie_value_for(TOKEN).unwrap();
        let (disabled, _) = AdminGate::from_token(None);
        assert!(!disabled.is_admin(&headers_with_cookie(&format!("{ADMIN_COOKIE}={value}"))));
    }

    #[test]
    fn cookie_headers_have_safe_attributes() {
        let set = set_cookie_header("abc");
        for attribute in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
            assert!(set.contains(attribute), "{attribute}");
        }
        assert!(clear_cookie_header().contains("Max-Age=0"));
    }
}
