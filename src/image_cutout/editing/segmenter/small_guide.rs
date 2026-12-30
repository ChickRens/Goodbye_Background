//! 縁の処理（`mask_smoother`・`foreground_colors`）を縮小版の上で計算するための土台。
//!
//! 縁の処理で使う「周囲の平均」はなだらかなので、縮小版で計算してから元の大きさに補間しても結果はほぼ同じで、
//! 計算量とメモリは画像の大きさに関係なく一定になる。

use fast_image_resize as fr;
use rayon::prelude::*;

/// 縮小版の長辺（画素）。元画像がこれより小さければ縮小しない。
const LONG_SIDE: usize = 1024;

/// SAM2 のマスクの 1 辺の画素数。縁のずれ・ぼけの大きさは、このマスクの 1 画素（マス）の大きさで決まる。
const MASK_SIDE: usize = 256;

/// 縮小版の大きさ。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SmallSize {
    pub width: usize,
    pub height: usize,
}

impl SmallSize {
    pub fn for_image(width: usize, height: usize) -> Self {
        let long_side = width.max(height);
        if long_side <= LONG_SIDE {
            return Self { width, height };
        }
        let shrink = |length: usize| (length * LONG_SIDE).div_ceil(long_side).max(1);
        Self { width: shrink(width), height: shrink(height) }
    }

    /// マスクの `cells` マス分の長さを、縮小版の画素数にする。
    pub fn cells_to_pixels(&self, cells: f32) -> usize {
        let cell = self.width.max(self.height) as f32 / MASK_SIDE as f32;
        ((cells * cell).round() as usize).max(2)
    }
}

/// 1 面（f32）を縮小する。縮小率に合わせて周囲を平均するので、間引きによるギザギザは出ない。
pub fn shrink_plane(values: &[f32], width: usize, height: usize, small: SmallSize) -> Vec<f32> {
    if (small.width, small.height) == (width, height) {
        return values.to_vec();
    }
    resize(bytemuck::cast_slice(values), width, height, small, fr::PixelType::F32)
}

/// RGBA を縮小し、0〜1 の R・G・B の 3 面にする。
pub fn shrink_rgb(rgba: &[u8], width: usize, height: usize, small: SmallSize) -> [Vec<f32>; 3] {
    let shrunken;
    let pixels = if (small.width, small.height) == (width, height) {
        rgba
    } else {
        shrunken = resize(rgba, width, height, small, fr::PixelType::U8x4);
        &shrunken
    };
    [0, 1, 2].map(|channel| {
        pixels.par_chunks_exact(4).map(|pixel| pixel[channel] as f32 / 255.0).collect()
    })
}

fn resize<T: bytemuck::Pod>(
    bytes: &[u8],
    width: usize,
    height: usize,
    small: SmallSize,
    pixel_type: fr::PixelType,
) -> Vec<T> {
    let source = fr::images::ImageRef::new(width as u32, height as u32, bytes, pixel_type)
        .expect("source size does not match its data");
    let mut target = fr::images::Image::new(small.width as u32, small.height as u32, pixel_type);
    // アルファを掛けずに縮小する（元画像のアルファは縁の計算に使わない）。
    let options = fr::ResizeOptions::new()
        .resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::Box))
        .use_alpha(false);
    fr::Resizer::new()
        .resize(&source, &mut target, &options)
        .expect("resize failed in small_guide");
    bytemuck::pod_collect_to_vec(target.buffer())
}

/// 縮小版の面を元の大きさの位置で読む（バイリニア補間、画素の中心合わせ）。1 行分の横位置を先に計算しておく。
pub struct Upsampler {
    small: SmallSize,
    height: usize,
    columns: Vec<(usize, usize, f32)>,
}

impl Upsampler {
    pub fn new(small: SmallSize, width: usize, height: usize) -> Self {
        let columns = (0..width).map(|x| source_position(x, width, small.width)).collect();
        Self { small, height, columns }
    }

    pub fn row(&self, y: usize) -> UpsampledRow<'_> {
        let (upper, lower, weight) = source_position(y, self.height, self.small.height);
        UpsampledRow {
            upper: upper * self.small.width,
            lower: lower * self.small.width,
            weight,
            columns: &self.columns,
        }
    }
}

pub struct UpsampledRow<'a> {
    upper: usize,
    lower: usize,
    weight: f32,
    columns: &'a [(usize, usize, f32)],
}

impl UpsampledRow<'_> {
    pub fn at(&self, plane: &[f32], x: usize) -> f32 {
        let (left, right, weight) = self.columns[x];
        let upper = plane[self.upper + left] * (1.0 - weight) + plane[self.upper + right] * weight;
        let lower = plane[self.lower + left] * (1.0 - weight) + plane[self.lower + right] * weight;
        upper * (1.0 - self.weight) + lower * self.weight
    }
}

fn source_position(at: usize, length: usize, small_length: usize) -> (usize, usize, f32) {
    let position = ((at as f32 + 0.5) * small_length as f32 / length as f32 - 0.5)
        .clamp(0.0, (small_length - 1) as f32);
    let first = position as usize;
    (first, (first + 1).min(small_length - 1), position - first as f32)
}

#[cfg(test)]
mod small_guide_test {
    use super::{SmallSize, Upsampler, shrink_plane, shrink_rgb};

    #[test]
    fn small_size_keeps_small_images_and_limits_the_long_side() {
        assert_eq!(SmallSize::for_image(600, 400), SmallSize { width: 600, height: 400 });
        assert_eq!(SmallSize::for_image(4096, 2048), SmallSize { width: 1024, height: 512 });
        assert_eq!(SmallSize::for_image(8000, 2), SmallSize { width: 1024, height: 1 });
    }

    // 縮小してから元の大きさで読むと、なだらかな面は元に戻ること（位置がずれていないこと）。
    #[test]
    fn upsampling_a_shrunken_ramp_restores_it() {
        let (width, height) = (4096usize, 8usize);
        let ramp: Vec<f32> = (0..width * height).map(|i| (i % width) as f32 / width as f32).collect();
        let small = SmallSize::for_image(width, height);

        let shrunken = shrink_plane(&ramp, width, height, small);
        let upsampler = Upsampler::new(small, width, height);
        let row = upsampler.row(5);

        for x in 8..width - 8 {
            assert!((row.at(&shrunken, x) - ramp[x]).abs() < 1e-4, "x = {x}");
        }
    }

    // 透明な画素の色も、そのまま縮小に使うこと。
    #[test]
    fn shrink_rgb_ignores_alpha() {
        let rgba = [255u8, 128, 0, 0].repeat(2048 * 2);
        let small = SmallSize::for_image(2048, 2);

        let [r, g, b] = shrink_rgb(&rgba, 2048, 2, small);

        assert!(r.iter().all(|value| *value == 1.0));
        assert!(g.iter().all(|value| (*value - 128.0 / 255.0).abs() < 1e-6));
        assert!(b.iter().all(|value| *value == 0.0));
    }
}
