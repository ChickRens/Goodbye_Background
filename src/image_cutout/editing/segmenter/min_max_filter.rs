//! 最小値・最大値フィルタ（各画素の周囲 (2r+1)^2 の最小・最大）。`hair_strands` が縮小版の上で使う。
//!
//! 「2 個分の最大」から「4 個分」「8 個分」と倍にしていくので、半径が大きくても計算は少ししか増えない。
//! 画像の外は無いものとして扱う。

/// 周囲の最大値。白い所（値の大きい所）が `radius` だけ広がる。
pub fn local_max(values: &[f32], width: usize, height: usize, radius: usize) -> Vec<f32> {
    filter(values, width, height, radius, f32::NEG_INFINITY, f32::max)
}

/// 周囲の最小値。白い所が `radius` だけ縮む。
pub fn local_min(values: &[f32], width: usize, height: usize, radius: usize) -> Vec<f32> {
    filter(values, width, height, radius, f32::INFINITY, f32::min)
}

/// `outside` は画像の外に置く値で、`pick` に渡しても結果に影響しないもの。
fn filter(
    values: &[f32],
    width: usize,
    height: usize,
    radius: usize,
    outside: f32,
    pick: impl Fn(f32, f32) -> f32 + Copy,
) -> Vec<f32> {
    debug_assert_eq!(values.len(), width * height);
    let window = 2 * radius + 1;

    // 横方向。前後に `radius` 個ずつ足した行で「i から i + size - 1 までの最大」を倍々に伸ばす。
    let mut horizontal = vec![outside; values.len()];
    let mut line = vec![outside; width + 2 * radius];
    for (source, target) in values.chunks_exact(width).zip(horizontal.chunks_exact_mut(width)) {
        line.fill(outside);
        line[radius..radius + width].copy_from_slice(source);
        let mut size = 1;
        while size * 2 <= window {
            for i in 0..line.len() - size {
                line[i] = pick(line[i], line[i + size]);
            }
            size *= 2;
        }
        for (x, value) in target.iter_mut().enumerate() {
            *value = pick(line[x], line[x + window - size]);
        }
    }

    // 縦方向。同じことを行ごとまとめて行う。
    let rows = height + 2 * radius;
    let mut columns = vec![outside; rows * width];
    columns[radius * width..(radius + height) * width].copy_from_slice(&horizontal);
    let mut size = 1;
    while size * 2 <= window {
        for i in 0..(rows - size) * width {
            columns[i] = pick(columns[i], columns[i + size * width]);
        }
        size *= 2;
    }
    let last = (window - size) * width;
    (0..values.len()).map(|i| pick(columns[i], columns[i + last])).collect()
}

#[cfg(test)]
mod min_max_filter_test {
    use super::{local_max, local_min};

    fn naive(values: &[f32], width: usize, height: usize, radius: usize, pick: fn(f32, f32) -> f32) -> Vec<f32> {
        let window = |at: usize, length: usize| at.saturating_sub(radius)..=(at + radius).min(length - 1);
        (0..width * height)
            .map(|i| {
                window(i / width, height)
                    .flat_map(|y| window(i % width, width).map(move |x| values[y * width + x]))
                    .reduce(pick)
                    .unwrap()
            })
            .collect()
    }

    // 定義どおり 1 画素ずつ数えた結果と一致すること（画像より大きい半径・1 行だけの画像も）。
    #[test]
    fn matches_a_naive_filter() {
        for (width, height) in [(13, 9), (1, 7), (7, 1), (1, 1)] {
            let values: Vec<f32> = (0..width * height).map(|i| ((i * 37 + 11) % 101) as f32).collect();
            for radius in [0, 1, 2, 3, 5, 20] {
                assert_eq!(
                    local_max(&values, width, height, radius),
                    naive(&values, width, height, radius, f32::max),
                    "最大 {width}x{height} 半径 {radius}"
                );
                assert_eq!(
                    local_min(&values, width, height, radius),
                    naive(&values, width, height, radius, f32::min),
                    "最小 {width}x{height} 半径 {radius}"
                );
            }
        }
    }
}
