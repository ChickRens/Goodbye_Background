//! `/save` のリクエスト: `{ "session_id": "UUID文字列", "background": "transparent" | "white" }`。
//! `background` は省略できる（省略 = 透明）。更新前から開いたままのページは送ってこない。

use crate::image_cutout::image::completed::background::SaveBackground;

#[derive(serde::Deserialize)]
pub struct SaveRequest {
    pub session_id: String,
    #[serde(default)]
    pub background: SaveBackground,
}

#[cfg(test)]
mod save_request_test {
    use super::SaveRequest;
    use crate::image_cutout::image::completed::background::SaveBackground;

    fn background_of(json: &str) -> Result<SaveBackground, serde_json::Error> {
        serde_json::from_str::<SaveRequest>(json).map(|request| request.background)
    }

    // 更新前から開いたままのページは background を送らない。今までどおり透明で保存できること。
    #[test]
    fn background_defaults_to_transparent() {
        assert_eq!(
            background_of(r#"{"session_id":"a"}"#).unwrap(),
            SaveBackground::Transparent
        );
    }

    #[test]
    fn background_accepts_the_two_choices_only() {
        assert_eq!(
            background_of(r#"{"session_id":"a","background":"white"}"#).unwrap(),
            SaveBackground::White
        );
        assert_eq!(
            background_of(r#"{"session_id":"a","background":"transparent"}"#).unwrap(),
            SaveBackground::Transparent
        );
        assert!(background_of(r#"{"session_id":"a","background":"black"}"#).is_err());
    }
}
