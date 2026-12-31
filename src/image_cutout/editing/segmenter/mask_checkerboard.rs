//! SAM2 のマスクに出る市松模様（1 マスおきの明暗）を消す。
//!
//! mask decoder は小さな特徴量を転置畳み込みで 2 倍ずつ拡大して 256x256 にするので、自信の無い所
//! （ロジットが 0 付近 = 髪の周りなど）に、縦横とも 2 マス周期の明暗が残る。そのまま拡大すると、縁に黒い点々が並ぶ
//! （2026-12-31 に本物のモデルで発生。点の間隔が 1280px の写真で横 10px・縦 6.7px = ちょうど 2 マスだった）。
//!
//! 縦横に [1, 2, 1] / 4 で混ぜる。この重みは 2 マス周期の明暗をちょうど 0 にし、なだらかな所はほとんど変えない。

use ndarray::{Array4, ArrayView4};

pub fn remove_checkerboard(mask: ArrayView4<f32>) -> Array4<f32> {
    let (batch, channel, height, width) = mask.dim();
    let horizontal = Array4::from_shape_fn((batch, channel, height, width), |(b, c, y, x)| {
        let (left, right) = neighbors(x, width);
        (mask[[b, c, y, left]] + 2.0 * mask[[b, c, y, x]] + mask[[b, c, y, right]]) / 4.0
    });
    Array4::from_shape_fn((batch, channel, height, width), |(b, c, y, x)| {
        let (upper, lower) = neighbors(y, height);
        (horizontal[[b, c, upper, x]] + 2.0 * horizontal[[b, c, y, x]] + horizontal[[b, c, lower, x]]) / 4.0
    })
}

/// 両隣の位置（端では自分自身）。
fn neighbors(at: usize, length: usize) -> (usize, usize) {
    (at.saturating_sub(1), (at + 1).min(length - 1))
}

#[cfg(test)]
mod mask_checkerboard_test {
    use ndarray::Array4;

    use super::remove_checkerboard;

    // 1 マスおきの明暗が消えて、平均の値だけが残ること。
    #[test]
    fn removes_alternating_cells() {
        let patterns: [fn(usize, usize) -> usize; 3] = [|y, x| y + x, |_, x| x, |y, _| y];
        for pattern in patterns {
            let mask = Array4::from_shape_fn((1, 1, 16, 16), |(_, _, y, x)| {
                0.5 + if pattern(y, x) % 2 == 0 { 2.0 } else { -2.0 }
            });

            let smooth = remove_checkerboard(mask.view());

            for y in 1..15 {
                for x in 1..15 {
                    assert!((smooth[[0, 0, y, x]] - 0.5).abs() < 1e-5, "({y}, {x}) = {}", smooth[[0, 0, y, x]]);
                }
            }
        }
    }

    // なだらかな坂（ふつうの縁）は、位置も傾きも変えないこと。
    #[test]
    fn keeps_a_smooth_slope() {
        let mask = Array4::from_shape_fn((1, 1, 8, 16), |(_, _, _, x)| x as f32 * 2.0 - 15.0);

        let smooth = remove_checkerboard(mask.view());

        for x in 1..15 {
            assert!((smooth[[0, 0, 3, x]] - mask[[0, 0, 3, x]]).abs() < 1e-5);
        }
    }

    // 1x1 など小さなマスクでも落ちないこと。
    #[test]
    fn handles_tiny_masks() {
        for (height, width) in [(1, 1), (1, 4), (4, 1), (2, 2)] {
            let mask = Array4::from_elem((1, 1, height, width), 3.0);
            assert!(remove_checkerboard(mask.view()).iter().all(|value| (*value - 3.0).abs() < 1e-6));
        }
    }
}
