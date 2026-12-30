//! `POST /get-completed` ハンドラ。`/save` で作った保存用画像を返す。
//! Content-Type は中身の形式に合わせる（透明の背景 = `image/webp`、白い背景 = `image/jpeg`）。

use std::sync::Arc;

use axum::{Json, body::Body, extract::State, response::Response};

use crate::{
    api::handler::image_cutout::get_completed::request::GetCompletedRequest,
    composition::wiring::App,
    image_cutout::image::image::id::ImageId,
    image_cutout::image_io::get_completed::{input::GetCompletedInput, output::GetCompletedOutput},
    presentation::errors::{app_error::AppError, presentation_error::PresentationError},
};

#[axum::debug_handler]
pub async fn get_completed_image(
    State(app): State<Arc<App>>,
    Json(request): Json<GetCompletedRequest>,
) -> Result<Response, AppError> {
    println!("Getting image start");
    let image_id = request.image_id;
    let image_id = ImageId::from_str(&image_id).map_err(|err| PresentationError::from(err))?;

    let input = GetCompletedInput::new(image_id);

    let output = app.get_completed_image(input).await?;

    Ok(image_response(output))
}

fn image_response(output: GetCompletedOutput) -> Response {
    Response::builder()
        .header("Content-Type", output.format().content_type())
        .body(Body::from(output.into_data()))
        .unwrap()
}

#[cfg(test)]
mod get_completed_handler_test {
    use super::image_response;
    use crate::image_cutout::{
        image::completed::completed_image::CompletedImageFormat,
        image_io::get_completed::output::GetCompletedOutput,
    };

    // フロントは Content-Type でファイルの拡張子を決めるので、中身の形式と一致すること。
    #[test]
    fn content_type_matches_the_format() {
        for (format, expected) in [
            (CompletedImageFormat::WebP, "image/webp"),
            (CompletedImageFormat::Jpeg, "image/jpeg"),
        ] {
            let response = image_response(GetCompletedOutput::new(vec![1, 2, 3], format));
            assert_eq!(response.headers()["Content-Type"], expected);
        }
    }
}
