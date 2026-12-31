//! 背景が無地に近い所で、SAM2 のマスクから漏れた毛先を拾い、髪の隙間に残った背景を透明にする。
//!
//! `mask_smoother` が合わせ直せるのは縁から数マスまで。256x256 のマスクには細い毛が入らないので、毛先は縁から
//! 10〜20 マス外にあり、逆に髪の束の隙間は埋まって、元の背景がそのまま残る（2026-12-31 に実際の写真で発生）。
//! 背景が無地に近ければ「背景の色と違うか」だけで毛を見分けられる。
//!
//! 1. 被写体の外側の色から、場所ごとの背景の色 B を見積もる（毛が混ざらないよう、B に近い画素だけで平均し直す）
//! 2. 各画素の「背景らしくなさ」K を B との色の差で決める（0 = 背景の色、1 = 被写体の色）
//! 3. マスクの外: K のうち **細い物だけ** を足す。影・隣の物は太いので入らない
//! 4. マスクの中: 3 で毛が見つかった所の近くだけ、背景の色の隙間を K まで下げる。
//!    隙間は影で少し暗くなるので、色の差は緩く見て、代わりに **明るさを除いた色み** が背景と同じことを
//!    条件にする（明るい肌は色みが、灰色の服は明るさが違うので残る）
//!
//! 背景が無地でない・被写体と背景の色が近い所では何もしない（元のアルファのまま）。
//! 弱点: 被写体のすぐ後ろの電線のような「無地の背景の上の細い物」は、毛と区別できず一緒に残る。
//!
//! 髪以外を壊さないための条件（影・商品の白い文字・明るい肌・灰色の服・複雑な背景）は、下のテストで固定している。
//! 値を変えるときは必ず通すこと。比較の数字は `docs/ARCHITECTURE.md` §8 の 18。

use ndarray::{Array4, ArrayView4};
use rayon::prelude::*;

use crate::image_cutout::{
    editing::segmenter::{
        box_filter::{box_mean, box_mean_planes},
        min_max_filter::{local_max, local_min},
        small_guide::{SmallSize, Upsampler, shrink_plane, shrink_rgb},
    },
    image::image::image::Image,
};

// 長さの単位は全てマスクのマス、色の差は RGB（0〜1）の距離。

/// 背景の色を平均する窓の半径と重み。近くに背景の見本がある所では狭い窓、無い所（髪の奥）では広い窓の値になる。
const BACKGROUND_WINDOWS: [(f32, f32); 3] = [(12.0, 1.0), (24.0, 1e-2), (48.0, 1e-4)];
/// 被写体の縁からこれだけ離れた所を、背景の見本にする。
const EDGE_MARGIN: f32 = 1.5;
/// 背景の色との差がこれ以下なら背景そのもの（写真のノイズ・JPEG の乱れ）。
const NOISE: f32 = 0.035;
/// 見本のうち背景の色に近い画素の割合。下の値以下なら「無地でない」、上の値以上なら「無地」。
const PLAIN: (f32, f32) = (0.8, 0.92);
/// 無地かどうかを見る窓の半径。毛のすぐ近くでは毛が割合を下げるので、広い窓も見て一番良い値を使う。
const PLAIN_WINDOWS: [f32; 3] = [12.0, 24.0, 36.0];
/// 被写体の色と背景の色の差。下の値以下なら見分けられないので何もしない。
const CONTRAST: (f32, f32) = (0.15, 0.3);
/// 毛先を探す範囲（縁からの距離）。
const REACH: f32 = 20.0;
/// これより太い（半径）物は毛とみなさない。
const STRAND_RADIUS: f32 = 2.0;
/// 毛があるかどうかを見る窓の半径と、毛の割合。
const HAIR_WINDOW: f32 = 8.0;
const HAIR_AMOUNT: (f32, f32) = (0.01, 0.04);
/// 隙間を抜く範囲（背景・毛先からの距離）と、隙間の幅の上限（半径）。
const GAP_DEPTH: f32 = 18.0;
const GAP_RADIUS: f32 = 5.0;
/// 隙間とみなす、背景の色との差（影で暗くなった分も含む）と、明るさを除いた色みの差。
/// 色の差の上限が無いと髪に挟まれた灰色の服が、色みの上限が無いと明るい肌（首など）が透ける。
const GAP_DIFFERENCE: (f32, f32) = (0.36, 0.45);
const GAP_HUE: (f32, f32) = (0.06, 0.09);

pub struct HairStrands;

impl HairStrands {
    /// `alpha`（`mask_smoother` の結果）を書き換える。`logits` は同じ大きさに拡大したマスク。
    pub fn refine(alpha: &mut Array4<f32>, logits: ArrayView4<f32>, image: &Image) {
        let size = image.image_size();
        let (width, height) = (size.width() as usize, size.height() as usize);
        assert_eq!(alpha.dim(), (1, 1, height, width));
        assert_eq!(logits.dim(), (1, 1, height, width));
        let alpha = alpha.as_slice_mut().expect("Alpha must be contiguous");
        let logits = logits.as_slice().expect("Mask must be contiguous");
        let rgba = image.image_data().image();

        let small = SmallSize::for_image(width, height);
        let guide = SmallGuide {
            size: small,
            rgb: shrink_rgb(rgba, width, height, small),
            alpha: shrink_plane(alpha, width, height, small),
            subject: shrink_plane(logits, width, height, small)
                .into_iter()
                .map(|logit| if logit > 0.5 { 1.0 } else { 0.0 })
                .collect(),
        };
        let Some(plan) = guide.plan() else { return };

        let upsampler = Upsampler::new(small, width, height);
        alpha.par_chunks_exact_mut(width).enumerate().for_each(|(y, row)| {
            let sampler = upsampler.row(y);
            for (x, alpha) in row.iter_mut().enumerate() {
                let (add, cut) = (sampler.at(&plan.add, x), sampler.at(&plan.cut, x));
                if add == 0.0 && cut == 0.0 {
                    continue;
                }
                let pixel = &rgba[(y * width + x) * 4..][..3];
                let difference: f32 = (0..3)
                    .map(|c| (pixel[c] as f32 / 255.0 - sampler.at(&plan.background[c], x)).powi(2))
                    .sum();
                let not_background =
                    ramp(difference.sqrt(), (NOISE, sampler.at(&plan.subject_difference, x)));
                let added = alpha.max(add * not_background);
                *alpha = added * (1.0 - cut) + added.min(not_background) * cut;
            }
        });
    }
}

/// 縮小版の写真とマスク。
struct SmallGuide {
    size: SmallSize,
    rgb: [Vec<f32>; 3],
    alpha: Vec<f32>,
    /// マスクが被写体としている所が 1、ほかは 0。
    subject: Vec<f32>,
}

/// どこをどれだけ直すか（縮小版）。色の比較そのものは元の解像度で行う。
struct Plan {
    background: [Vec<f32>; 3],
    /// 背景の色との差がこれ以上なら、完全に被写体の色。
    subject_difference: Vec<f32>,
    /// 毛先として足してよい度合い（0〜1）。
    add: Vec<f32>,
    /// 隙間として抜いてよい度合い（0〜1）。
    cut: Vec<f32>,
}

impl SmallGuide {
    /// 直す所が無ければ `None`。
    fn plan(&self) -> Option<Plan> {
        // 背景の見本: 被写体の縁から少し離れた外側
        let covered = zip_map(&self.subject, &self.alpha, f32::max);
        let outside: Vec<f32> = self
            .local_max(&covered, EDGE_MARGIN)
            .into_iter()
            .map(|covered| if covered < 0.01 { 1.0 } else { 0.0 })
            .collect();
        if !outside.contains(&1.0) || !self.subject.contains(&1.0) {
            return None;
        }

        let background = self.background_color(&outside);
        let difference = self.difference_from(&background);
        let (contrast, subject_difference) = self.contrast(&difference);
        let usable = zip_map(&self.plainness(&difference, &outside), &contrast, |a, b| a * b);
        if usable.iter().all(|usable| *usable == 0.0) {
            return None;
        }
        let not_background: Vec<f32> = zip_map(&difference, &subject_difference, |difference, full| {
            ramp(difference, (NOISE, full))
        });

        let near_subject = self.local_max(&self.subject, REACH);
        let thin = self.thinness(&not_background);
        let add: Vec<f32> =
            (0..usable.len()).map(|i| usable[i] * near_subject[i] * thin[i]).collect();
        let strands: Vec<f32> =
            (0..add.len()).map(|i| add[i] * not_background[i] * (1.0 - self.alpha[i])).collect();
        let hair = self.hair_nearby(&strands);
        if hair.iter().all(|hair| *hair == 0.0) {
            return None;
        }

        let gaps = self.gaps(&not_background, &difference, &background);
        let near_outside = self.local_max(&outside, GAP_DEPTH);
        let cut = (0..usable.len()).map(|i| usable[i] * hair[i] * gaps[i] * near_outside[i]).collect();
        Some(Plan { background, subject_difference, add, cut })
    }

    /// 場所ごとの背景の色。髪の奥のように見本が近くに無い所へは、広い窓の値が伸びていく。
    fn background_color(&self, outside: &[f32]) -> [Vec<f32>; 3] {
        let mut background = self.average_color(outside.to_vec());
        // 外側の毛・隣の物を見本から外すため、今の見積もりに近い画素ほど重くして平均し直す
        for spread in [0.12f32, 0.06] {
            let weight = self
                .difference_from(&background)
                .iter()
                .zip(outside)
                .map(|(difference, outside)| {
                    outside * (-difference * difference / (2.0 * spread * spread)).exp()
                })
                .collect();
            background = self.average_color(weight);
        }
        background
    }

    fn average_color(&self, weight: Vec<f32>) -> [Vec<f32>; 3] {
        let mut planes: Vec<Vec<f32>> = self
            .rgb
            .par_iter()
            .map(|plane| zip_map(plane, &weight, |value, weight| value * weight))
            .collect();
        planes.push(weight);

        let means = BACKGROUND_WINDOWS
            .map(|(cells, share)| (self.box_mean_planes(&planes, cells), share));
        let total = |plane: usize, i: usize| -> f32 {
            means.iter().map(|(planes, share)| planes[plane][i] * share).sum()
        };
        let count = self.alpha.len();
        [0, 1, 2].map(|channel| {
            (0..count).into_par_iter().map(|i| total(channel, i) / (total(3, i) + 1e-9)).collect()
        })
    }

    fn difference_from(&self, background: &[Vec<f32>; 3]) -> Vec<f32> {
        (0..self.alpha.len())
            .into_par_iter()
            .map(|i| {
                (0..3).map(|c| (self.rgb[c][i] - background[c][i]).powi(2)).sum::<f32>().sqrt()
            })
            .collect()
    }

    /// 背景がどれだけ無地か（0〜1）。見本のうち、見積もった背景の色に合う画素の割合で決める。
    fn plainness(&self, difference: &[f32], outside: &[f32]) -> Vec<f32> {
        let matching = zip_map(difference, outside, |difference, outside| {
            if difference < NOISE * 1.5 { outside } else { 0.0 }
        });
        let planes = [matching, outside.to_vec()];
        let mut best = vec![0.0f32; difference.len()];
        for cells in PLAIN_WINDOWS {
            let means = self.box_mean_planes(&planes, cells);
            for (i, best) in best.iter_mut().enumerate() {
                let samples = means[1][i];
                *best = best.max(means[0][i] / (samples + 1e-6) * ramp(samples, (0.02, 0.08)));
            }
        }
        best.into_iter().map(|share| ramp(share, PLAIN)).collect()
    }

    /// （被写体と背景の色が見分けられる度合い, 完全に被写体とみなす色の差）
    fn contrast(&self, difference: &[f32]) -> (Vec<f32>, Vec<f32>) {
        let solid = zip_map(&self.subject, &self.alpha, |subject, alpha| {
            if alpha > 0.95 { subject } else { 0.0 }
        });
        // マスクは隙間の背景も被写体に含むので、ただの平均だと隙間の近くで小さくなり、影で暗くなった背景まで
        // 被写体の色に見えてしまう。背景との差が大きい画素ほど重くして平均する。
        let weight = zip_map(difference, &solid, |difference, solid| difference * solid);
        let weighted = zip_map(difference, &weight, |difference, weight| difference * weight);
        let means = self.box_mean_planes(&[weighted, weight, solid], BACKGROUND_WINDOWS[0].0);
        (0..difference.len())
            .map(|i| {
                let samples = means[2][i];
                let subject = means[0][i] / (means[1][i] + 1e-6);
                (ramp(subject, CONTRAST) * ramp(samples, (0.005, 0.02)), (subject * 0.8).max(0.12))
            })
            .unzip()
    }

    /// 細い物ほど 1。`STRAND_RADIUS` より太い物は「縮めてから広げる」と元に戻るので、差が残らない。
    fn thinness(&self, not_background: &[f32]) -> Vec<f32> {
        let thick = self.local_max(&self.local_min(not_background, STRAND_RADIUS), STRAND_RADIUS);
        let thin = zip_map(not_background, &thick, |value, thick| (value - thick).max(0.0));
        zip_map(&self.grow(&thin), &self.grow(not_background), |thin, value| {
            ramp(thin / (value + 1e-4), (0.3, 0.7))
        })
    }

    /// 毛先が見つかった所の近く（0〜1）。
    fn hair_nearby(&self, strands: &[f32]) -> Vec<f32> {
        let amount = self.box_mean(strands, HAIR_WINDOW);
        let hair: Vec<f32> = self
            .local_max(&amount, GAP_DEPTH - HAIR_WINDOW)
            .into_iter()
            .map(|amount| ramp(amount, HAIR_AMOUNT))
            .collect();
        self.box_mean(&hair, 2.0)
    }

    /// 背景が見えている、毛に囲まれた隙間（0〜1）。
    fn gaps(
        &self,
        not_background: &[f32],
        difference: &[f32],
        background: &[Vec<f32>; 3],
    ) -> Vec<f32> {
        // 周りを毛に囲まれた、背景に近い色の所
        let filled = self.local_min(&self.local_max(not_background, GAP_RADIUS), GAP_RADIUS);
        let hollow = self.grow(&zip_map(&filled, not_background, |filled, value| filled - value));

        let shaded_background: Vec<f32> = (0..difference.len())
            .into_par_iter()
            .map(|i| {
                let hue = hue_difference(
                    std::array::from_fn(|c| self.rgb[c][i]),
                    std::array::from_fn(|c| background[c][i]),
                );
                (1.0 - ramp(difference[i], GAP_DIFFERENCE)) * (1.0 - ramp(hue, GAP_HUE))
            })
            .collect();

        zip_map(&hollow, &self.grow(&shaded_background), |hollow, background| {
            ramp(hollow, (0.3, 0.6)) * background
        })
    }

    fn grow(&self, values: &[f32]) -> Vec<f32> {
        local_max(values, self.size.width, self.size.height, 1)
    }

    fn local_max(&self, values: &[f32], cells: f32) -> Vec<f32> {
        local_max(values, self.size.width, self.size.height, self.size.cells_to_pixels(cells))
    }

    fn local_min(&self, values: &[f32], cells: f32) -> Vec<f32> {
        local_min(values, self.size.width, self.size.height, self.size.cells_to_pixels(cells))
    }

    fn box_mean(&self, values: &[f32], cells: f32) -> Vec<f32> {
        box_mean(values, self.size.width, self.size.height, self.size.cells_to_pixels(cells))
    }

    fn box_mean_planes(&self, planes: &[Vec<f32>], cells: f32) -> Vec<Vec<f32>> {
        let radius = self.size.cells_to_pixels(cells);
        box_mean_planes(planes, self.size.width, self.size.height, radius)
    }
}

/// 明るさの違いを除いた、背景との色みの差。影で暗くなっただけの背景なら、ほぼ 0 になる。
fn hue_difference(color: [f32; 3], background: [f32; 3]) -> f32 {
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let brightness = dot(color, background) / (dot(background, background) + 1e-6);
    let hue: [f32; 3] = std::array::from_fn(|c| color[c] - brightness.min(1.1) * background[c]);
    dot(hue, hue).sqrt()
}

/// `from` 以下で 0、`to` 以上で 1 になる坂。
fn ramp(value: f32, (from, to): (f32, f32)) -> f32 {
    ((value - from) / (to - from)).clamp(0.0, 1.0)
}

fn zip_map(left: &[f32], right: &[f32], f: impl Fn(f32, f32) -> f32 + Sync) -> Vec<f32> {
    left.par_iter().zip(right).map(|(left, right)| f(*left, *right)).collect()
}

#[cfg(test)]
mod hair_strands_test {
    use ndarray::Array4;

    use super::HairStrands;
    use crate::image_cutout::image::image::{
        id::ImageId, image::Image, raw_data::ImageData, size::ImageSize,
    };

    const HEIGHT: usize = 300;
    /// マスクの 1 マスが 2 画素になる幅。
    const WIDTH: usize = 512;
    /// マスクはここから左を被写体とする。
    const MASK_EDGE: usize = 200;

    type Color = [u8; 3];
    const HAIR: Color = [50, 40, 35];
    const WALL: Color = [222, 229, 232];

    fn photo(color_at: impl Fn(usize, usize) -> Color) -> Image {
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

    /// 左側（x < `MASK_EDGE`）が被写体のマスクで `refine` を通した後のアルファ。
    fn refine(image: &Image) -> Array4<f32> {
        let logits = mask();
        let mut alpha = logits.mapv(|logit| logit.clamp(0.0, 1.0));
        HairStrands::refine(&mut alpha, logits.view(), image);
        alpha
    }

    fn mask() -> Array4<f32> {
        Array4::from_shape_fn((1, 1, HEIGHT, WIDTH), |(_, _, _, x)| {
            ((MASK_EDGE as f32 - x as f32) * 2.0).clamp(-10.0, 10.0)
        })
    }

    /// 12 画素おきに太さ 2 画素の毛が、マスクの 26 画素（13 マス）外まで伸びている所。
    fn is_strand(y: usize, x: usize) -> bool {
        y % 12 < 2 && x < MASK_EDGE + 26
    }

    #[track_caller]
    fn assert_kept(alpha: &Array4<f32>, y: usize, x: usize) {
        assert!(alpha[[0, 0, y, x]] > 0.8, "({y}, {x}) が欠けた: {}", alpha[[0, 0, y, x]]);
    }

    #[track_caller]
    fn assert_removed(alpha: &Array4<f32>, y: usize, x: usize) {
        assert!(alpha[[0, 0, y, x]] < 0.15, "({y}, {x}) に背景が残った: {}", alpha[[0, 0, y, x]]);
    }

    // マスクから大きくはみ出した毛先を拾い、毛と毛の間の背景は拾わないこと。
    #[test]
    fn adds_strands_far_outside_the_mask() {
        let image = photo(|y, x| if x < MASK_EDGE || is_strand(y, x) { HAIR } else { WALL });

        let alpha = refine(&image);

        assert_kept(&alpha, 144, MASK_EDGE + 20);
        assert_removed(&alpha, 150, MASK_EDGE + 20);
        assert_eq!(alpha[[0, 0, 144, 400]], 0.0);
    }

    // SAM2 は髪の束の隙間を埋めてしまう。隙間から見える背景を透明にすること。影で暗くなった隙間も抜く
    // （暗くなった分だけは薄く残る。そこまで消すと、半透明の細い毛や白髪も消えてしまう）。
    #[test]
    fn clears_the_background_seen_through_gaps() {
        let shaded = WALL.map(|channel| (channel as f32 * 0.78) as u8);
        for (wall_in_gap, limit) in [(WALL, 0.15), (shaded, 0.5)] {
            let image = photo(|y, x| match x {
                _ if x < MASK_EDGE - 24 || is_strand(y, x) => HAIR,
                _ if x < MASK_EDGE => wall_in_gap,
                _ => WALL,
            });

            let alpha = refine(&image);

            for x in [MASK_EDGE - 6, MASK_EDGE - 16] {
                let left = alpha[[0, 0, 150, x]];
                assert!(left < limit, "x = {x} に背景 {wall_in_gap:?} が残った: {left}");
            }
            assert_kept(&alpha, 144, MASK_EDGE - 12);
            assert_eq!(alpha[[0, 0, 150, 100]], 1.0);
        }
    }

    // 明るい肌は白っぽい背景と明るさが近い。髪の隙間から見える頬を透かさないこと。
    #[test]
    fn keeps_light_skin_next_to_hair() {
        const SKIN: Color = [234, 212, 189];
        let image = photo(|y, x| match x {
            _ if is_strand(y, x) => HAIR,
            _ if x < MASK_EDGE - 24 => SKIN,
            _ if x < MASK_EDGE => HAIR,
            _ => WALL,
        });

        let alpha = refine(&image);

        for x in [100, MASK_EDGE - 40, MASK_EDGE - 28] {
            assert_eq!(alpha[[0, 0, 150, x]], 1.0, "x = {x}");
        }
    }

    // 髪に挟まれ、下で背景に直接触れている明るい首や灰色の服を透かさないこと。
    // 首は色みだけ、灰色の服は明るさだけが白い背景と違う。
    #[test]
    fn keeps_a_bright_neck_and_grey_clothes_between_locks_of_hair() {
        for (name, color) in [("首", [240, 232, 215]), ("灰色の服", [150, 155, 157])] {
            let image = photo(|y, x| match (y, x) {
                _ if y < 200 && is_strand(y, x) => HAIR,
                (100..200, 172..186) => color,
                (200.., 172..186) => WALL,
                _ if x < MASK_EDGE => HAIR,
                _ => WALL,
            });

            let alpha = refine(&image);

            for (y, x) in [(196, 179), (190, 175), (188, 182), (150, 179)] {
                assert_eq!(alpha[[0, 0, y, x]], 1.0, "({y}, {x}) の{name}が透けた");
            }
            assert!(alpha[[0, 0, 206, 179]] < 0.3, "{name}の下の背景が残った");
        }
    }

    // 白い背景の商品写真で、商品の白い文字に穴を開けないこと（はみ出した毛が無ければ、中は触らない）。
    #[test]
    fn keeps_white_lettering_on_a_dark_product() {
        let image = photo(|y, x| match x {
            _ if (150..190).contains(&x) && y % 20 < 5 => WALL,
            _ if x < MASK_EDGE => HAIR,
            _ => WALL,
        });

        let alpha = refine(&image);

        assert_eq!(alpha[[0, 0, 142, 185]], 1.0);
        assert_eq!(alpha[[0, 0, 142, 160]], 1.0);
    }

    // 影（太くなだらか）と隣の物（太い）を、被写体に足さないこと。
    #[test]
    fn adds_neither_shadows_nor_neighbouring_objects() {
        let shadow = |x: usize| {
            let strength = 0.6 * (1.0 - (x - MASK_EDGE) as f32 / 24.0).max(0.0);
            WALL.map(|channel| (channel as f32 * (1.0 - strength)) as u8)
        };
        let image = photo(|y, x| match x {
            _ if x < MASK_EDGE => HAIR,
            _ if y > 276 => shadow(x),
            212..230 if y < 18 => [40, 90, 160],
            _ => WALL,
        });

        let alpha = refine(&image);

        for (y, x) in [(290, 206), (290, 212), (8, 218), (8, 224)] {
            assert_removed(&alpha, y, x);
        }
    }

    // 背景が無地でない所では背景の色を見積もれないので、何も変えないこと。
    #[test]
    fn changes_nothing_on_a_busy_background() {
        let image = photo(|y, x| {
            if x < MASK_EDGE || is_strand(y, x) {
                return HAIR;
            }
            let noise = (y / 3 * 7919 + x / 3 * 104729) % 211;
            [noise as u8, (noise * 5 % 256) as u8, (noise * 11 % 256) as u8]
        });

        let alpha = refine(&image);

        assert_eq!(alpha, mask().mapv(|logit| logit.clamp(0.0, 1.0)));
    }

    // 極端に小さい・細長い画像、被写体だけ・背景だけのマスクでも落ちず、何も変えないこと。
    #[test]
    fn handles_tiny_thin_and_uniform_images() {
        for (height, width) in [(2u16, 2u16), (2, 8000), (8000, 2)] {
            for logit in [5.0, -5.0] {
                let size = ImageSize::new(height, width).unwrap();
                let pixels = vec![200u8; height as usize * width as usize * 4];
                let image = Image::new(ImageData::new(pixels), ImageId::new(), size);
                let logits = Array4::from_elem((1, 1, height as usize, width as usize), logit);
                let before = logits.mapv(|logit: f32| logit.clamp(0.0, 1.0));
                let mut alpha = before.clone();

                HairStrands::refine(&mut alpha, logits.view(), &image);

                assert_eq!(alpha, before, "{height}x{width}");
            }
        }
    }
}
