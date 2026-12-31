//! A/B テストの 1 つの出来事。experiment_events テーブルの 1 行に対応する。
//!
//! 値は誰でも送れるので、ここで決まった形のものだけを通す（それ以外は `new` が `None` で、記録しない）:
//! - `client_id` は必須。A/B は「同じ人（同じブラウザ）」を追って数えるので、無いと使えない
//! - `experiment` は英小文字・数字・`-` だけの `MAX_EXPERIMENT_CHARS` 文字以内（例: `try-button`）
//! - `variant` は `a`（今のまま）か `b`（変えたもの）
//! - `event` は `ExperimentEventKind` のどれか

use uuid::Uuid;

pub const MAX_EXPERIMENT_CHARS: usize = 50;

/// どちらの側に振り分けられたか。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// 今のまま（比較の基準）
    A,
    /// 変えたもの
    B,
}

impl Variant {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "a" => Some(Self::A),
            "b" => Some(Self::B),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::A => "a",
            Self::B => "b",
        }
    }
}

/// 何が起きたか。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExperimentEventKind {
    /// トップ（index.html）を開いた。A/B テスト中は、どちらに振り分けられたかを見せた時点
    Exposure,
    /// お試し画像のボタンを押した
    TryClick,
    /// お試し画像のアップロードが成功した
    TryUpload,
    /// お試し画像を保存した（1 回ごと）
    TrySave,
    /// 自分の写真のアップロードが成功した（1 枚ごと。お試し画像は数えない）
    OwnUpload,
}

impl ExperimentEventKind {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "exposure" => Some(Self::Exposure),
            "try_click" => Some(Self::TryClick),
            "try_upload" => Some(Self::TryUpload),
            "try_save" => Some(Self::TrySave),
            "own_upload" => Some(Self::OwnUpload),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Exposure => "exposure",
            Self::TryClick => "try_click",
            Self::TryUpload => "try_upload",
            Self::TrySave => "try_save",
            Self::OwnUpload => "own_upload",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExperimentEvent {
    client_id: Uuid,
    experiment: String,
    variant: Variant,
    kind: ExperimentEventKind,
}

impl ExperimentEvent {
    pub fn new(
        client_id: Option<Uuid>,
        experiment: Option<&str>,
        variant: Option<&str>,
        kind: Option<&str>,
    ) -> Option<Self> {
        let experiment = experiment.filter(|e| is_valid_experiment(e))?.to_string();
        Some(Self {
            client_id: client_id?,
            experiment,
            variant: Variant::parse(variant?)?,
            kind: ExperimentEventKind::parse(kind?)?,
        })
    }

    pub fn client_id(&self) -> Uuid {
        self.client_id
    }

    pub fn experiment(&self) -> &str {
        &self.experiment
    }

    pub fn variant(&self) -> Variant {
        self.variant
    }

    pub fn kind(&self) -> ExperimentEventKind {
        self.kind
    }
}

fn is_valid_experiment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_EXPERIMENT_CHARS
        && value.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[cfg(test)]
mod experiment_event_test {
    use uuid::Uuid;

    use super::{ExperimentEvent, ExperimentEventKind, Variant};

    fn event(id: Option<Uuid>, experiment: &str, variant: &str, kind: &str) -> Option<ExperimentEvent> {
        ExperimentEvent::new(id, Some(experiment), Some(variant), Some(kind))
    }

    #[test]
    fn accepts_known_values() {
        let id = Uuid::new_v4();
        for (kind, expected) in [
            ("exposure", ExperimentEventKind::Exposure),
            ("try_click", ExperimentEventKind::TryClick),
            ("try_upload", ExperimentEventKind::TryUpload),
            ("try_save", ExperimentEventKind::TrySave),
            ("own_upload", ExperimentEventKind::OwnUpload),
        ] {
            let e = event(Some(id), "try-button", "b", kind).unwrap();
            assert_eq!(e.client_id(), id);
            assert_eq!(e.experiment(), "try-button");
            assert_eq!(e.variant(), Variant::B);
            assert_eq!(e.kind(), expected);
            assert_eq!(e.kind().as_str(), kind);
        }
        assert_eq!(event(Some(id), "x1", "a", "exposure").unwrap().variant().as_str(), "a");
    }

    #[test]
    fn without_client_id_is_not_recorded() {
        assert_eq!(event(None, "try-button", "a", "exposure"), None);
    }

    #[test]
    fn rejects_unknown_variant_or_event() {
        let id = Some(Uuid::new_v4());
        for variant in ["", "A", "c", "ab"] {
            assert_eq!(event(id, "try-button", variant, "exposure"), None, "{variant}");
        }
        for kind in ["", "click", "EXPOSURE", "own-upload"] {
            assert_eq!(event(id, "try-button", "a", kind), None, "{kind}");
        }
        assert_eq!(ExperimentEvent::new(id, Some("try-button"), None, Some("exposure")), None);
        assert_eq!(ExperimentEvent::new(id, Some("try-button"), Some("a"), None), None);
    }

    #[test]
    fn rejects_odd_experiment_names() {
        let id = Some(Uuid::new_v4());
        let long = "a".repeat(51);
        for name in ["", "Try-Button", "try button", "try_button", "お試し", long.as_str()] {
            assert_eq!(event(id, name, "a", "exposure"), None, "{name}");
        }
        assert!(event(id, &"a".repeat(50), "a", "exposure").is_some());
        assert_eq!(ExperimentEvent::new(id, None, Some("a"), Some("exposure")), None);
    }
}
