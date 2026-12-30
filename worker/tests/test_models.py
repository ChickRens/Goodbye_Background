"""cutout/models.py のマスクデコーダの固定（SHA-256）と、Hugging Face から取るグラフの一覧のテスト。"""

import hashlib

import pytest

from cutout.models import GRAPH_NAMES, MASK_DECODER_FILE, MASK_DECODER_SHA256, verify_sha256


def test_verify_sha256_accepts_matching_file(tmp_path):
    path = tmp_path / "mask.onnx"
    path.write_bytes(b"abc")
    verify_sha256(path, hashlib.sha256(b"abc").hexdigest())


def test_verify_sha256_rejects_other_file(tmp_path):
    path = tmp_path / "mask.onnx"
    path.write_bytes(b"abc")
    with pytest.raises(ValueError, match="mask"):
        verify_sha256(path, "0" * 64)


def test_graph_names_exclude_mask_decoder():
    # マスクデコーダは自前で書き出したもの（Modal Volume）を使い、Hugging Face からは取らない
    assert "mask_decoder" not in GRAPH_NAMES
    assert len(GRAPH_NAMES) == 4


def test_modal_apps_mount_the_models_volume():
    # modal_app.py / measure_app.py は cutout をトップレベルで import しないので、Volume の名前を文字列で書いている。
    # cutout.models.MODELS_VOLUME と食い違わないことを確かめる
    from pathlib import Path

    from cutout.models import MODELS_VOLUME

    worker = Path(__file__).resolve().parents[1]
    for rel in ("modal_app.py", "measure/measure_app.py"):
        assert f'modal.Volume.from_name("{MODELS_VOLUME}")' in (worker / rel).read_text(), rel


def test_mask_decoder_is_pinned_to_the_validated_file():
    # Rust の segmenter_sam2.rs の MASK_DECODER_SHA256 と同じ値（仕様 2026-11-16 §2.1）
    assert MASK_DECODER_FILE == "mask_decoder_with_mask_v1.onnx"
    assert MASK_DECODER_SHA256 == "ba8862fdba8cb0027f7314bfb649fe18c16852a792ad6ca0dc76818aacac6ba6"


def _identity_fp16(path):
    """fp16 の入力をそのまま返す ONNX グラフを書く。"""
    import onnx
    from onnx import TensorProto, helper

    io = [helper.make_tensor_value_info(n, TensorProto.FLOAT16, [2, 3]) for n in ("x", "y")]
    graph = helper.make_graph([helper.make_node("Identity", ["x"], ["y"])], "g", io[:1], io[1:])
    onnx.save(helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8), path)


def test_graph_keeps_fp16_outputs_and_reports_the_input_type(tmp_path):
    """fp16 → fp32 → fp16 と往復させない（1 フレームに数十 ms かかっていた）。値は次のグラフの入力の型に直すときに 1 回だけ変える。"""
    import numpy as np

    from cutout.models import OnnxGraph

    _identity_fp16(tmp_path / "g.onnx")
    g = OnnxGraph(tmp_path / "g.onnx", "cpu")
    assert g.input_dtype("x") == np.float16
    x = np.array([[0.1, -1024, 6e-8], [1, 2, 3]], np.float32)
    y = g.run(x=x)["y"]
    assert y.dtype == np.float16 and np.array_equal(y, x.astype(np.float16))
