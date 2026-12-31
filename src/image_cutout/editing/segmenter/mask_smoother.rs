//! マスクの縁を元画像の輪郭に沿わせる（カラーのガイデッドフィルタ。He et al. 2010 / Fast Guided Filter 2015）。
//!
//! SAM2 のマスクは 256x256 しかないので、拡大した縁は写真の輪郭から数画素〜十数画素ずれ、髪や毛は丸ごと落ちる。
//! そこで縁の近くだけ、「色が被写体側に近いか、背景側に近いか」でアルファを決め直す。
//!
//! 計算（縮小版の各画素の周囲、半径 = マスク `RADIUS_CELLS` マス分の窓で。窓を狭めながら 3 回繰り返す）:
//! - p = clamp(ロジット, 0, 1), I = 写真の RGB
//! - a = (Σ + eps·E)^-1 cov(I, p), b = mean(p) - a・mean(I)  … 窓の中で p を色の一次式で近似する
//! - R = 近似が p の散らばりをどれだけ説明できたか（決定係数。0〜1）
//! - a・b・R を元の大きさに補間し、q = a・I + b を **元の解像度の色** で計算する（だから細い毛も残る）
//! - 出力 = R に応じて q と p を混ぜたもの（0〜1 のアルファ）
//!
//! R で混ぜるのが「もや」を出さないための要。前景と背景の色が似ていて手がかりが無い所では R が 0 に近くなり、
//! 元のマスクの縁がそのまま残る。縁から離れた所は p が一定（散らばり 0）なので R = 0 になり、何も変わらない。
//!
//! 以前の版（輝度だけ・半径 16px 固定・eps 0.1・「ロジットが 0.5 から遠いほど元の値を残す」）は、フィルタ無しと
//! ほとんど同じ結果だった。正解のアルファがある写真での比較は `docs/ARCHITECTURE.md` §8 の 18 を参照。
//!
//! 入力はロジットのまま渡す（sigmoid を掛けない）。

use ndarray::{Array4, ArrayView4};
use rayon::prelude::*;

use crate::image_cutout::{
    editing::segmenter::{
        box_filter::{box_mean, box_mean_planes},
        small_guide::{SmallSize, Upsampler, shrink_plane, shrink_rgb},
    },
    image::image::image::Image,
};

/// 窓の半径（マスクの何マス分か）。大きいほど長い毛や大きなずれを直せるが、背景の似た色も拾いやすくなる。
/// 広い窓で縁を写真の輪郭へ寄せ、窓を狭めながら合わせ直す（1 回だけだと、ずれが半分ほど残る）。
const RADIUS_CELLS: [f32; 3] = [4.0, 3.0, 2.0];
/// 色の散らばりがこの値（標準偏差で約 2.5/255）より小さい所では、色の違いを手がかりにしない。
const EPS: f32 = 1e-4;
/// 決定係数がこれ以下なら元のマスクだけ、`FULL_FIT` 以上なら写真に合わせた値だけを使う。
const NO_FIT: f32 = 0.3;
const FULL_FIT: f32 = 0.7;
/// 一次式の近似は 0 と 1 に届ききらないので、両端をこの幅だけ切り落として伸ばす。残すと薄い「もや」になる。
const TRIM: f32 = 0.1;

pub struct SAM2MaskSmoother;

impl SAM2MaskSmoother {
    /// ロジットのマスク（`original_image` と同じ大きさ）→ 0〜1 のアルファ。
    pub fn smoothing(mask: ArrayView4<f32>, original_image: &Image) -> Array4<f32> {
        let (_, _, height, width) = mask.dim();
        assert_eq!(height, original_image.image_size().height() as usize);
        assert_eq!(width, original_image.image_size().width() as usize);

        let logits = mask.as_slice().expect("Mask must be contiguous");
        let rgba = original_image.image_data().image();

        let mut output = Array4::<f32>::zeros((1, 1, height, width));
        let alpha = output.as_slice_mut().expect("Output must be contiguous");
        alpha
            .par_iter_mut()
            .zip(logits.par_iter())
            .for_each(|(alpha, logit)| *alpha = logit.clamp(0.0, 1.0));

        let small = SmallSize::for_image(width, height);
        let rgb = shrink_rgb(rgba, width, height, small);
        let upsampler = Upsampler::new(small, width, height);
        for radius_cells in RADIUS_CELLS {
            let small_alpha = shrink_plane(alpha, width, height, small);
            let model =
                LocalColorModel::fit(&rgb, &small_alpha, small, small.cells_to_pixels(radius_cells));
            Self::follow_colors(alpha, rgba, width, &model, &upsampler);
        }

        output
    }

    /// 縁の近くのアルファを、その画素の色から計算し直した値に寄せる。
    fn follow_colors(
        alpha: &mut [f32],
        rgba: &[u8],
        width: usize,
        model: &LocalColorModel,
        upsampler: &Upsampler,
    ) {
        alpha.par_chunks_exact_mut(width).enumerate().for_each(|(y, row)| {
            let sampler = upsampler.row(y);
            for (x, alpha) in row.iter_mut().enumerate() {
                let fit = ((sampler.at(&model.fit, x) - NO_FIT) / (FULL_FIT - NO_FIT)).clamp(0.0, 1.0);
                if fit == 0.0 {
                    continue;
                }
                let pixel = &rgba[(y * width + x) * 4..][..3];
                let mut from_color = sampler.at(&model.offset, x);
                for (slope, value) in model.slope.iter().zip(pixel) {
                    from_color += sampler.at(slope, x) * *value as f32 / 255.0;
                }
                let from_color = ((from_color - TRIM) / (1.0 - 2.0 * TRIM)).clamp(0.0, 1.0);
                *alpha = from_color * fit + *alpha * (1.0 - fit);
            }
        });
    }
}

/// 窓ごとの一次式 `alpha ≈ slope・RGB + offset` と、その当てはまり（決定係数）。大きさは縮小版。
struct LocalColorModel {
    slope: [Vec<f32>; 3],
    offset: Vec<f32>,
    fit: Vec<f32>,
}

impl LocalColorModel {
    fn fit(rgb: &[Vec<f32>; 3], alpha: &[f32], small: SmallSize, radius: usize) -> Self {
        let [r, g, b] = rgb;
        let product = |left: &[f32], right: &[f32]| -> Vec<f32> {
            left.iter().zip(right).map(|(left, right)| left * right).collect()
        };

        let means = box_mean_planes(
            &[
                r.clone(), g.clone(), b.clone(), alpha.to_vec(),
                product(r, alpha), product(g, alpha), product(b, alpha), product(alpha, alpha),
                product(r, r), product(r, g), product(r, b), product(g, g), product(g, b), product(b, b),
            ],
            small.width,
            small.height,
            radius,
        );

        let local: Vec<[f32; 5]> = (0..alpha.len())
            .into_par_iter()
            .map(|i| Self::fit_window(std::array::from_fn(|plane| means[plane][i])))
            .collect();

        // 1 画素は複数の窓に入るので、その窓すべての式を平均する（ガイデッドフィルタの 2 段目）。
        let smooth = |plane: usize| {
            let values: Vec<f32> = local.iter().map(|window| window[plane]).collect();
            box_mean(&values, small.width, small.height, radius)
        };
        let mut planes: Vec<Vec<f32>> = (0..5usize).into_par_iter().map(smooth).collect();
        let fit = planes.pop().expect("5 planes");
        let offset = planes.pop().expect("5 planes");
        let slope = planes.try_into().expect("3 slopes");
        Self { slope, offset, fit }
    }

    /// 窓の平均値から [slope R, G, B, offset, 決定係数] を求める。
    fn fit_window(mean: [f32; 14]) -> [f32; 5] {
        let [r, g, b, p, rp, gp, bp, pp, rr, rg, rb, gg, gb, bb] = mean;

        let alpha_variance = pp - p * p;
        // 窓の中のマスクが一定（= 縁から離れている）。元のマスクを使うので式は要らない。
        if alpha_variance < 1e-5 {
            return [0.0, 0.0, 0.0, p, 0.0];
        }

        let covariance = [rp - r * p, gp - g * p, bp - b * p];
        // 色の共分散行列（対称）+ eps
        let (m00, m01, m02) = (rr - r * r + EPS, rg - r * g, rb - r * b);
        let (m11, m12, m22) = (gg - g * g + EPS, gb - g * b, bb - b * b + EPS);
        // 余因子行列 / 行列式 = 逆行列
        let (c00, c01, c02) = (m11 * m22 - m12 * m12, m02 * m12 - m01 * m22, m01 * m12 - m02 * m11);
        let (c11, c12, c22) = (m00 * m22 - m02 * m02, m01 * m02 - m00 * m12, m00 * m11 - m01 * m01);
        let determinant = m00 * c00 + m01 * c01 + m02 * c02;
        let [x, y, z] = covariance;
        let slope = [
            (c00 * x + c01 * y + c02 * z) / determinant,
            (c01 * x + c11 * y + c12 * z) / determinant,
            (c02 * x + c12 * y + c22 * z) / determinant,
        ];

        let explained = slope[0] * x + slope[1] * y + slope[2] * z;
        let fit = (explained / (alpha_variance + 1e-4)).clamp(0.0, 1.0);
        let offset = p - slope[0] * r - slope[1] * g - slope[2] * b;
        [slope[0], slope[1], slope[2], offset, fit]
    }
}

#[cfg(test)]
mod mask_smoother_test {
    use ndarray::Array4;

    use super::SAM2MaskSmoother;
    use crate::image_cutout::image::image::{
        id::ImageId, image::Image, raw_data::ImageData, size::ImageSize,
    };

    const HEIGHT: usize = 200;
    const WIDTH: usize = 512;

    fn image_from(color_at: impl Fn(usize, usize) -> [u8; 3]) -> Image {
        let mut pixels = Vec::with_capacity(HEIGHT * WIDTH * 4);
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                let [r, g, b] = color_at(y, x);
                pixels.extend_from_slice(&[r, g, b, 255]);
            }
        }
        let size = ImageSize::new(HEIGHT as u16, WIDTH as u16).unwrap();
        Image::new(ImageData::new(pixels), ImageId::new(), size)
    }

    /// 左側が前景で、x = `boundary` でロジットが 0 をまたぐマスク（1 画素あたり 2 ずつ変わる）。
    fn left_side_mask(boundary: f32) -> Array4<f32> {
        Array4::from_shape_fn((1, 1, HEIGHT, WIDTH), |(_, _, _, x)| {
            ((boundary - x as f32) * 2.0).clamp(-20.0, 20.0)
        })
    }

    const HAIR: [u8; 3] = [60, 40, 30];
    const SKY: [u8; 3] = [150, 200, 250];

    // マスクの境界が写真の輪郭から 1 マス（この大きさでは 2 画素）ずれていても、写真の輪郭の位置で切り替わること。
    #[test]
    fn moves_the_boundary_to_the_edge_in_the_photo() {
        let image = image_from(|_, x| if x < 256 { HAIR } else { SKY });

        for mask_boundary in [254.0, 258.0] {
            let alpha = SAM2MaskSmoother::smoothing(left_side_mask(mask_boundary).view(), &image);

            assert!(alpha[[0, 0, 100, 254]] > 0.8, "境界 {mask_boundary}: 輪郭の内側が欠けている");
            assert!(alpha[[0, 0, 100, 257]] < 0.2, "境界 {mask_boundary}: 輪郭の外側に背景が残っている");
        }
    }

    // マスクからはみ出した細い毛束を拾い、毛束の間の背景は拾わないこと。
    #[test]
    fn keeps_thin_strands_outside_the_mask() {
        // x < 256 は体。そこから 4 画素だけ、8 画素おきに太さ 2 画素の毛が伸びる。
        let image = image_from(|y, x| if x < 256 || (x < 260 && y % 8 < 2) { HAIR } else { SKY });

        let alpha = SAM2MaskSmoother::smoothing(left_side_mask(256.0).view(), &image);

        assert!(alpha[[0, 0, 96, 258]] > 0.7, "毛が消えている: {}", alpha[[0, 0, 96, 258]]);
        assert!(alpha[[0, 0, 100, 258]] < 0.1, "毛の間に背景が残っている: {}", alpha[[0, 0, 100, 258]]);
    }

    // 写真に手がかりが無い（前景と背景が同じ色）所では、元のマスクの境界をそのまま使うこと。
    // ここでぼかすと被写体の周りに「もや」が出る。
    #[test]
    fn keeps_the_mask_boundary_where_the_photo_has_no_edge() {
        let image = image_from(|_, _| [128, 128, 128]);
        let mask = left_side_mask(256.0);

        let alpha = SAM2MaskSmoother::smoothing(mask.view(), &image);

        for x in 0..WIDTH {
            let expected = mask[[0, 0, 100, x]].clamp(0.0, 1.0);
            assert!((alpha[[0, 0, 100, x]] - expected).abs() < 0.01, "x = {x}");
        }
    }

    // 被写体と同じ色の物が離れた所にあっても拾わず、被写体の内側に背景色があっても穴を開けないこと。
    #[test]
    fn changes_nothing_far_from_the_mask_boundary() {
        let image = image_from(|_, x| match x {
            100..110 => SKY,
            400..420 => HAIR,
            _ if x < 256 => HAIR,
            _ => SKY,
        });

        let alpha = SAM2MaskSmoother::smoothing(left_side_mask(256.0).view(), &image);

        assert_eq!(alpha[[0, 0, 100, 105]], 1.0);
        assert_eq!(alpha[[0, 0, 100, 410]], 0.0);
    }

    // 極端に小さい・細長い画像でも落ちないこと。
    #[test]
    fn handles_tiny_and_very_thin_images() {
        for (height, width) in [(2u16, 2u16), (2, 8000), (8000, 2)] {
            let size = ImageSize::new(height, width).unwrap();
            let pixels = vec![200u8; height as usize * width as usize * 4];
            let image = Image::new(ImageData::new(pixels), ImageId::new(), size);
            let mask = Array4::from_elem((1, 1, height as usize, width as usize), 5.0);

            let alpha = SAM2MaskSmoother::smoothing(mask.view(), &image);

            assert!(alpha.iter().all(|value| *value == 1.0), "{height}x{width}");
        }
    }
}
