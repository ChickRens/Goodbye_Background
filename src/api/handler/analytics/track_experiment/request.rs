//! `POST /track-experiment` の本文。どれも省略できる（足りない・おかしい値は `ExperimentEvent::new` で弾く）。

use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct TrackExperimentRequest {
    pub experiment: Option<String>,
    pub variant: Option<String>,
    pub event: Option<String>,
}
