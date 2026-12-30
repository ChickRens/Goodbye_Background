//! 縁の半透明の画素から、混ざっている背景の色を取り除く。
//!
//! 縁の画素の色は、カメラの中で既に「被写体の色 × alpha + 背景の色 × (1 - alpha)」に混ざっている。
//! アルファだけを付けて別の背景に重ねると、元の背景の色が縁取りのように残る。
//!
//! 周囲の被写体の色 F と背景の色 B をアルファを重みにした平均で見積もり、混ざり方の式から被写体の色を逆算する
//! （Forte 2021「Approximate Fast Foreground Colour Estimation」と同じ形）:
//! `color = F + alpha * (I - alpha * F - (1 - alpha) * B)`
//!
//! F と B はなだらかなので縮小版で計算する。変えるのは半透明の画素の RGB だけ。

use rayon::prelude::*;

use crate::image_cutout::{
    editing::segmenter::{
        box_filter::box_mean_planes,
        small_guide::{SmallSize, Upsampler, shrink_plane, shrink_rgb},
    },
    image::image::size::ImageSize,
};

/// 周囲の色を見る半径（マスクの何マス分か）。縁の半透明の帯より広くして、帯の両側の色を必ず含める。
const RADIUS_CELLS: f32 = 4.0;
/// 重みの合計が 0 の所での 0 除算を防ぐ。
const EPS: f32 = 1e-5;

pub struct ForegroundColors;

impl ForegroundColors {
    /// `rgba` はアルファを書き込み済みの画像（元画像の色のまま）。
    pub fn remove_background_color(rgba: &mut [u8], size: &ImageSize) {
        let (width, height) = (size.width() as usize, size.height() as usize);
        let is_mixed = |alpha: u8| alpha > 0 && alpha < 255;
        if !rgba.par_chunks_exact(4).any(|pixel| is_mixed(pixel[3])) {
            return;
        }

        let small = SmallSize::for_image(width, height);
        let rgb = shrink_rgb(rgba, width, height, small);
        let alpha: Vec<f32> = rgba.par_chunks_exact(4).map(|pixel| pixel[3] as f32 / 255.0).collect();
        let alpha = shrink_plane(&alpha, width, height, small);
        // 4 乗して、混ざった画素より「ほぼ被写体だけ」「ほぼ背景だけ」の画素を強く効かせる。
        let background_weight: Vec<f32> = alpha.iter().map(|alpha| (1.0 - alpha).powi(4)).collect();
        let subject_weight: Vec<f32> = alpha.iter().map(|alpha| alpha.powi(4)).collect();
        let subject = Self::average_color(&rgb, subject_weight, small);
        let background = Self::average_color(&rgb, background_weight, small);
        let upsampler = Upsampler::new(small, width, height);

        rgba.par_chunks_exact_mut(width * 4).enumerate().for_each(|(y, row)| {
            let sampler = upsampler.row(y);
            for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
                if !is_mixed(pixel[3]) {
                    continue;
                }
                let alpha = pixel[3] as f32 / 255.0;
                for channel in 0..3 {
                    let mixed = pixel[channel] as f32 / 255.0;
                    let subject = sampler.at(&subject[channel], x);
                    let background = sampler.at(&background[channel], x);
                    let color =
                        subject + alpha * (mixed - alpha * subject - (1.0 - alpha) * background);
                    pixel[channel] = (color * 255.0).round().clamp(0.0, 255.0) as u8;
                }
            }
        });
    }

    /// 重み付きの、周囲の平均の色（R・G・B の 3 面）。
    fn average_color(rgb: &[Vec<f32>; 3], weight: Vec<f32>, small: SmallSize) -> Vec<Vec<f32>> {
        let mut planes: Vec<Vec<f32>> = rgb
            .par_iter()
            .map(|plane| plane.iter().zip(&weight).map(|(value, weight)| value * weight).collect())
            .collect();
        planes.push(weight);

        let radius = small.cells_to_pixels(RADIUS_CELLS);
        let mut means = box_mean_planes(&planes, small.width, small.height, radius);
        let total = means.pop().expect("weight plane");
        means.par_iter_mut().for_each(|plane| {
            plane.iter_mut().zip(&total).for_each(|(value, total)| *value /= total + EPS);
        });
        means
    }
}

#[cfg(test)]
mod foreground_colors_test {
    use super::ForegroundColors;
    use crate::image_cutout::image::image::size::ImageSize;

    const WIDTH: usize = 512;
    const HEIGHT: usize = 32;
    const RED: [f32; 3] = [200.0, 20.0, 20.0];
    const GREEN: [f32; 3] = [20.0, 200.0, 20.0];

    /// 左が赤い被写体、右が緑の背景。x = 250〜253 は両方が混ざった縁（alpha 0.8, 0.6, 0.4, 0.2）。
    fn red_subject_on_green() -> Vec<u8> {
        let mut rgba = Vec::new();
        for _ in 0..HEIGHT {
            for x in 0..WIDTH {
                let alpha = match x {
                    0..250 => 1.0,
                    250..254 => 0.8 - 0.2 * (x - 250) as f32,
                    _ => 0.0,
                };
                for channel in 0..3 {
                    rgba.push((alpha * RED[channel] + (1.0 - alpha) * GREEN[channel]).round() as u8);
                }
                rgba.push((alpha * 255.0f32).round() as u8);
            }
        }
        rgba
    }

    fn pixel(rgba: &[u8], y: usize, x: usize) -> &[u8] {
        &rgba[(y * WIDTH + x) * 4..][..4]
    }

    // 半透明の縁に混ざった背景の緑が消え、被写体の赤に戻ること。
    #[test]
    fn removes_background_color_from_semi_transparent_edge() {
        let mut rgba = red_subject_on_green();

        ForegroundColors::remove_background_color(&mut rgba, &ImageSize::new(32, 512).unwrap());

        for x in 250..254 {
            let edge = pixel(&rgba, 16, x);
            assert!(edge[0] > 180 && edge[1] < 40, "x = {x}: 背景の色が残っている {edge:?}");
        }
    }

    // 不透明・透明の画素の色と、すべての画素の alpha は変えないこと。
    #[test]
    fn keeps_alpha_and_the_colors_of_opaque_and_transparent_pixels() {
        let before = red_subject_on_green();
        let mut after = before.clone();

        ForegroundColors::remove_background_color(&mut after, &ImageSize::new(32, 512).unwrap());

        for (old, new) in before.chunks_exact(4).zip(after.chunks_exact(4)) {
            assert_eq!(old[3], new[3]);
            if old[3] == 0 || old[3] == 255 {
                assert_eq!(old, new);
            }
        }
    }
}
