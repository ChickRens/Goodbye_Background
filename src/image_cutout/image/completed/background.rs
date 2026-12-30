//! 保存する画像の背景。`/save` のリクエストの `background` で選ぶ。

/// 既定は透明（`background` を送らない、更新前から開いたままのページもこれになる）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaveBackground {
    /// 背景を透明のまま WebP で保存する。
    #[default]
    Transparent,
    /// 背景を白で塗って JPEG で保存する（透過を使えない出品サイトなど向け）。
    White,
}
