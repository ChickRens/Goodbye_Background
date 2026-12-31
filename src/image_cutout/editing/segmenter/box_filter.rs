//! 平均フィルタ（各画素の周囲 (2r+1)^2 の平均）。`mask_smoother` と `foreground_colors` が縮小版の上で使う。
//!
//! 縦横それぞれ「入ってくる値を足し、出ていく値を引く」方式なので、半径に関係なく 1 画素あたり一定の計算量。
//! 端では画像の中に入っている画素だけで平均する。
//!
//! 合計は f64 で持つ。以前の積分画像（f32 で画像全体を累積）は大きな画像ほど丸め誤差が増え、
//! 分散のような「ほぼ同じ数どうしの引き算」が壊れていた。

use rayon::prelude::*;

/// 複数の面（チャンネル）をまとめて処理する。面どうしは独立なので並列に回す。
pub fn box_mean_planes(planes: &[Vec<f32>], width: usize, height: usize, radius: usize) -> Vec<Vec<f32>> {
    planes.par_iter().map(|plane| box_mean(plane, width, height, radius)).collect()
}

pub fn box_mean(values: &[f32], width: usize, height: usize, radius: usize) -> Vec<f32> {
    debug_assert_eq!(values.len(), width * height);

    // 横方向
    let mut horizontal = vec![0.0f32; values.len()];
    for (source, target) in values.chunks_exact(width).zip(horizontal.chunks_exact_mut(width)) {
        let mut sum: f64 = source[..radius.min(width)].iter().map(|value| *value as f64).sum();
        for x in 0..width {
            if x + radius < width {
                sum += source[x + radius] as f64;
            }
            if x > radius {
                sum -= source[x - radius - 1] as f64;
            }
            target[x] = (sum / window_length(x, width, radius)) as f32;
        }
    }

    // 縦方向（1 行ずつ、列ごとの合計を更新する）
    let mut output = vec![0.0f32; values.len()];
    let mut sums = vec![0.0f64; width];
    let row = |y: usize| &horizontal[y * width..(y + 1) * width];
    for y in 0..radius.min(height) {
        sums.iter_mut().zip(row(y)).for_each(|(sum, value)| *sum += *value as f64);
    }
    for (y, target) in output.chunks_exact_mut(width).enumerate() {
        if y + radius < height {
            sums.iter_mut().zip(row(y + radius)).for_each(|(sum, value)| *sum += *value as f64);
        }
        if y > radius {
            sums.iter_mut().zip(row(y - radius - 1)).for_each(|(sum, value)| *sum -= *value as f64);
        }
        let scale = 1.0 / window_length(y, height, radius);
        target.iter_mut().zip(&sums).for_each(|(value, sum)| *value = (sum * scale) as f32);
    }
    output
}

/// 位置 `at` を中心とする窓のうち、画像の中に入っている長さ。
fn window_length(at: usize, length: usize, radius: usize) -> f64 {
    ((at + radius).min(length - 1) - at.saturating_sub(radius) + 1) as f64
}

#[cfg(test)]
mod box_filter_test {
    use super::box_mean;

    // 定義どおりに数えた平均と一致すること（窓が画像より大きいときも含む）。
    #[test]
    fn box_mean_matches_the_definition() {
        let (width, height) = (9usize, 6usize);
        let values: Vec<f32> = (0..width * height).map(|i| ((i * 37) % 101) as f32 / 100.0).collect();

        for radius in [0usize, 1, 3, 20] {
            let actual = box_mean(&values, width, height, radius);

            for y in 0..height {
                for x in 0..width {
                    let mut window = Vec::new();
                    for wy in y.saturating_sub(radius)..=(y + radius).min(height - 1) {
                        for wx in x.saturating_sub(radius)..=(x + radius).min(width - 1) {
                            window.push(values[wy * width + wx]);
                        }
                    }
                    let expected = window.iter().sum::<f32>() / window.len() as f32;
                    assert!((actual[y * width + x] - expected).abs() < 1e-5, "r = {radius}, ({x}, {y})");
                }
            }
        }
    }
}
