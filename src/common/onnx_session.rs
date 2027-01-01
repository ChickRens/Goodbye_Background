//! ONNX モデルの読み込み。画像の切り抜きと動画のプレビューで同じ設定を使う。
//!
//! **定数畳み込み（ConstantFolding）は切る。** ONNX Runtime 1.24〜1.27 のこの最適化には、ほかの定数を使い回した値を
//! 作った後で元のメモリを解放し、そこをまた読む不具合がある。SAM2 の image encoder では位置の埋め込み
//! （`pos_embed_window`。8x8 の窓を画像全体に敷き詰める）がこれに当たり、起動のときの運で先頭の数個が壊れる。
//! 壊れると再起動するまで、全ての写真の切り抜きに 8 マスおきの四角い穴が開く（2027-01-01 に本番で発生）。
//! 全体が NaN になって何も残らないこともある。エラーは出ない。
//!
//! 代わりに image encoder が約 3 割遅くなる。1.28 以降では起きないので、ort を上げたら下のテストで確かめて戻してよい。
//! 詳しくは `docs/ARCHITECTURE.md` §8 の 20。

use std::path::Path;

use ort::session::{Session, builder::GraphOptimizationLevel};

pub fn load_onnx_session(path: &Path) -> ort::Result<Session> {
    Ok(Session::builder()?
        .with_optimization_level(GraphOptimizationLevel::Level3)?
        .with_disabled_optimizers("ConstantFolding")?
        .commit_from_file(path)?)
}

#[cfg(test)]
mod onnx_session_test {
    use std::{env, path::Path, process::Command};

    use ndarray::Array4;
    use ort::{
        session::{Session, builder::GraphOptimizationLevel},
        value::TensorRef,
    };

    use super::load_onnx_session;

    /// 位置の埋め込みだけを SAM2 と同じ形に組んだ小さいモデル（`test/onnx/make_pos_embed.py`）。
    const MODEL: &str = "test/onnx/pos_embed.onnx";

    fn run(mut session: Session) -> Vec<f32> {
        let x = Array4::<f32>::zeros((1, 32, 32, 16));
        let outputs = session
            .run(ort::inputs!["x" => TensorRef::from_array_view(&x).unwrap()])
            .unwrap();
        outputs["y"].try_extract_tensor::<f32>().unwrap().1.to_vec()
    }

    // 読み込んだモデルの重みが壊れていないこと（2027-01-01 に本番で、起動のときに壊れて切り抜きが穴だらけになった）。
    //
    // 壊れ方は「解放した後のメモリを読む」なので、ふつうに動かすとたまたま正しい値が残っていて気付けない。
    // glibc の MALLOC_PERTURB_ は解放したメモリを決まった値で塗りつぶすので、読んでいれば必ず結果が変わる。
    // この設定はプロセスの起動時にしか効かないので、このテストだけを子プロセスで動かし直す。
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    #[test]
    fn loads_weights_without_reading_freed_memory() {
        const PERTURB: &str = "MALLOC_PERTURB_";
        if env::var_os(PERTURB).is_none() {
            // 0xFF は f32 の NaN、0x7F は 3.4e38 になる
            for fill in ["255", "127"] {
                let child = Command::new(env::current_exe().unwrap())
                    .args(["--exact", "--nocapture"])
                    .arg("common::onnx_session::onnx_session_test::loads_weights_without_reading_freed_memory")
                    .env(PERTURB, fill)
                    .output()
                    .unwrap();
                let log = String::from_utf8_lossy(&child.stdout) + String::from_utf8_lossy(&child.stderr);
                assert!(child.status.success(), "{PERTURB}={fill} で壊れた:\n{log}");
                assert!(log.contains("1 passed"), "子プロセスでテストが動いていない:\n{log}");
            }
            return;
        }

        // 最適化を全て切ると、書き出したグラフをそのまま計算する
        let plain = Session::builder()
            .unwrap()
            .with_optimization_level(GraphOptimizationLevel::Disable)
            .unwrap()
            .commit_from_file(MODEL)
            .unwrap();

        let expected = run(plain);
        let actual = run(load_onnx_session(Path::new(MODEL)).unwrap());

        let broken = expected.iter().zip(&actual).filter(|(e, a)| !((*e - *a).abs() < 1e-4)).count();
        assert_eq!(broken, 0, "{} 個のうち {broken} 個の値が壊れている", expected.len());
    }
}
