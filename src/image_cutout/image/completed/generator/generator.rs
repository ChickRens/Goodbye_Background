//! `CompletedImageGenerator` の実装: 生 RGBA を WebP(quality 95, 非可逆, method 2) にエンコードする。
//!
//! `method`（0〜6）は圧縮の頑張り度で、画質（quality）とは別。小さいほど速いがファイルが大きくなる。
//! 4000x3000 での計測（2026-11）:
//!
//! | method | 時間 | サイズ |
//! |---|---|---|
//! | 4（libwebp の既定。以前の設定） | 2.55s | 1.12MB |
//! | **2（採用）** | 1.86s | 1.44MB |
//! | 0 | 0.87s | 1.74MB |
//!
//! 速度とサイズの中間として 2 を採用した（オーナー判断）。
//!
//! 注意: ファイル名と中身が他モジュールと逆（このファイルが実装側）。

use webp::{Encoder, WebPConfig};

use crate::image_cutout::image::{
    completed::{
        completed_image::{CompletedImage, CompletedImageFormat},
        generator::generator_impl::CompletedImageGenerator,
    },
    image::{image::Image, raw_data::ImageData},
};

#[derive(Debug, Clone)]
pub struct WebPCompletedImageGenerator;

impl CompletedImageGenerator for WebPCompletedImageGenerator {
    fn generate(&self, image: &Image) -> CompletedImage {
        let size = image.image_size();

        let encoder = Encoder::from_rgba(
            image.image_data().image(),
            size.width() as u32,
            size.height() as u32,
        );

        let mut config = WebPConfig::new().expect("WebPConfig init failed");
        config.quality = 95.0;
        config.method = 2;

        let webp = encoder
            .encode_advanced(&config)
            .expect("WebP encode failed")
            .to_vec();
        CompletedImage::new(
            Image::new(
                ImageData::new(webp),
                *image.image_id(),
                image.image_size().clone(),
            ),
            CompletedImageFormat::WebP,
        )
    }
}

impl WebPCompletedImageGenerator {
    pub fn new() -> Self {
        Self
    }
}

#[cfg(test)]
mod completed_image_generator_test {
    use super::WebPCompletedImageGenerator;
    use crate::image_cutout::image::{
        completed::{
            completed_image::CompletedImageFormat,
            generator::generator_impl::CompletedImageGenerator,
        },
        image::{id::ImageId, image::Image, raw_data::ImageData, size::ImageSize},
    };

    #[test]
    fn generate_returns_webp_bytes_and_preserves_metadata() {
        let size = ImageSize::new(2, 2).unwrap();
        let image_id = ImageId::new();
        let rgba = vec![
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let original = Image::new(ImageData::new(rgba), image_id, size.clone());

        let generated = WebPCompletedImageGenerator::new().generate(&original);
        let encoded = generated.into_image();
        let bytes = encoded.image_data().image();

        assert_eq!(bytes.len() >= 12, true);
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        assert_eq!(encoded.image_id(), original.image_id());
        assert_eq!(encoded.image_size(), original.image_size());
    }

    // 透明の保存は、元の大きさのまま、透けている所・残した所のアルファを変えないこと。
    #[test]
    fn webp_keeps_size_and_alpha() {
        let (width, height) = (24usize, 10usize);
        let alpha_at = |x: usize| if x < 12 { 0 } else { 255 };
        let rgba: Vec<u8> = (0..width * height)
            .flat_map(|i| [30, 60, 90, alpha_at(i % width)])
            .collect();
        let size = ImageSize::new(height as u16, width as u16).unwrap();
        let original = Image::new(ImageData::new(rgba), ImageId::new(), size);

        let completed = WebPCompletedImageGenerator::new().generate(&original);

        assert_eq!(completed.format(), CompletedImageFormat::WebP);
        let image = completed.into_image();
        let decoded = webp::Decoder::new(image.image_data().image())
            .decode()
            .unwrap();
        assert_eq!((decoded.width(), decoded.height()), (24, 10));
        for (i, pixel) in decoded.chunks_exact(4).enumerate() {
            assert_eq!(pixel[3], alpha_at(i % width), "x={}", i % width);
        }
    }
}
