//! `CompletedImageGenerator` の実装: 背景を白で塗り、元の大きさの JPEG(quality 92) にエンコードする。
//!
//! ブラウザ（canvas）ではなくサーバーで作る。iPhone の canvas は約 1,670 万画素までで、
//! 上限の 8000x8000（6,400 万画素）では失敗するか、縮めて保存することになるため。

use image::{GenericImageView, Rgb, codecs::jpeg::JpegEncoder};

use crate::image_cutout::image::{
    completed::{
        completed_image::{CompletedImage, CompletedImageFormat},
        generator::generator_impl::CompletedImageGenerator,
    },
    image::{image::Image, raw_data::ImageData},
};

const JPEG_QUALITY: u8 = 92;

#[derive(Debug, Clone)]
pub struct WhiteJpegCompletedImageGenerator;

/// 生 RGBA を「白い紙の上に置いた」RGB として読む見え方。
/// エンコーダが 1 画素ずつ読むときに混ぜるので、RGB の写し（8000x8000 で 192MB）を作らずに済む。
struct OnWhite<'a> {
    rgba: &'a [u8],
    width: u32,
    height: u32,
}

impl GenericImageView for OnWhite<'_> {
    type Pixel = Rgb<u8>;

    fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn get_pixel(&self, x: u32, y: u32) -> Rgb<u8> {
        let start = (y as usize * self.width as usize + x as usize) * 4;
        let pixel = &self.rgba[start..start + 4];
        Rgb([pixel[0], pixel[1], pixel[2]].map(|channel| blend_with_white(channel, pixel[3])))
    }
}

/// alpha が 0 なら必ず 255（真っ白）、255 なら元の色のまま。間は四捨五入。
fn blend_with_white(channel: u8, alpha: u8) -> u8 {
    let (channel, alpha) = (channel as u32, alpha as u32);
    ((channel * alpha + 255 * (255 - alpha) + 127) / 255) as u8
}

impl CompletedImageGenerator for WhiteJpegCompletedImageGenerator {
    fn generate(&self, image: &Image) -> CompletedImage {
        let size = image.image_size();
        let on_white = OnWhite {
            rgba: image.image_data().image(),
            width: size.width() as u32,
            height: size.height() as u32,
        };

        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
            .encode_image(&on_white)
            .expect("JPEG encode failed");

        CompletedImage::new(
            Image::new(ImageData::new(jpeg), *image.image_id(), size.clone()),
            CompletedImageFormat::Jpeg,
        )
    }
}

impl WhiteJpegCompletedImageGenerator {
    pub fn new() -> Self {
        Self
    }
}

#[cfg(test)]
mod white_jpeg_generator_test {
    use image::RgbImage;

    use super::WhiteJpegCompletedImageGenerator;
    use crate::image_cutout::image::{
        completed::{
            completed_image::{CompletedImage, CompletedImageFormat},
            generator::generator_impl::CompletedImageGenerator,
        },
        image::{id::ImageId, image::Image, raw_data::ImageData, size::ImageSize},
    };

    const WIDTH: usize = 40;
    const HEIGHT: usize = 24;

    /// 横に 3 つに分けた絵: 左 16px = 透明（中の色は黒）、真ん中 8px = 半透明の黒、右 16px = 不透明の赤。
    fn cutout() -> Image {
        let rgba: Vec<u8> = (0..WIDTH * HEIGHT)
            .flat_map(|i| match i % WIDTH {
                0..16 => [0, 0, 0, 0],
                16..24 => [0, 0, 0, 128],
                _ => [200, 30, 30, 255],
            })
            .collect();
        Image::new(
            ImageData::new(rgba),
            ImageId::new(),
            ImageSize::new(HEIGHT as u16, WIDTH as u16).unwrap(),
        )
    }

    fn decode(completed: CompletedImage) -> RgbImage {
        let image = completed.into_image();
        image::load_from_memory_with_format(image.image_data().image(), image::ImageFormat::Jpeg)
            .expect("JPEG として読めること")
            .into_rgb8()
    }

    #[track_caller]
    fn assert_near(actual: [u8; 3], expected: [u8; 3]) {
        for (a, e) in actual.iter().zip(expected) {
            assert!(a.abs_diff(e) <= 4, "{actual:?} は {expected:?} に近いはず");
        }
    }

    #[test]
    fn generates_full_size_jpeg_with_same_id() {
        let original = cutout();

        let completed = WhiteJpegCompletedImageGenerator::new().generate(&original);

        assert_eq!(completed.format(), CompletedImageFormat::Jpeg);
        assert_eq!(completed.image_id(), *original.image_id());
        assert_eq!(
            decode(completed).dimensions(),
            (WIDTH as u32, HEIGHT as u32)
        );
    }

    // 透明の所は、中に残っている元の写真の色に関わらず真っ白（255）になること。
    #[test]
    fn transparent_area_becomes_pure_white() {
        let decoded = decode(WhiteJpegCompletedImageGenerator::new().generate(&cutout()));

        for (x, y) in [(0, 0), (0, HEIGHT as u32 - 1), (7, 11)] {
            assert_eq!(decoded.get_pixel(x, y).0, [255, 255, 255], "({x}, {y})");
        }
    }

    // 半透明の縁は白と混ぜること（混ぜないと、被写体の周りに暗い線が出る）。
    #[test]
    fn half_transparent_edge_is_blended_with_white() {
        let decoded = decode(WhiteJpegCompletedImageGenerator::new().generate(&cutout()));

        assert_near(decoded.get_pixel(19, 11).0, [127, 127, 127]);
    }

    #[test]
    fn opaque_area_keeps_its_color() {
        let decoded = decode(WhiteJpegCompletedImageGenerator::new().generate(&cutout()));

        assert_near(decoded.get_pixel(WIDTH as u32 - 4, 11).0, [200, 30, 30]);
    }
}
