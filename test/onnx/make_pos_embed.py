"""
`pos_embed.onnx` を作る（`src/common/onnx_session.rs` のテスト用）。

SAM2 の image encoder のうち、位置の埋め込みを作る所（sam2/modeling/backbones/hieradet.py の `_get_pos_embed`）だけを、
小さい乱数の重みで同じ形に組んだもの。書き出しの設定は `scripts/image_encoder_export.py` と同じ
（`do_constant_folding=False`。tile が ONNX の If になり、ONNX Runtime 1.24 の不具合を踏む形になる）。

実行（リポジトリ直下から。torch と onnx が必要）:
    python test/onnx/make_pos_embed.py
"""
from pathlib import Path

import torch

CHANNELS = 16
SIDE = 32


class PosEmbed(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.pos_embed = torch.nn.Parameter(torch.randn(1, CHANNELS, 7, 7))
        self.pos_embed_window = torch.nn.Parameter(torch.randn(1, CHANNELS, 8, 8))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        height, width = x.shape[1:3]
        pos_embed = torch.nn.functional.interpolate(self.pos_embed, size=(height, width), mode="bicubic")
        pos_embed = pos_embed + self.pos_embed_window.tile(
            [whole // window for whole, window in zip(pos_embed.shape, self.pos_embed_window.shape)]
        )
        return x + pos_embed.permute(0, 2, 3, 1)


if __name__ == "__main__":
    torch.manual_seed(0)
    torch.onnx.export(
        PosEmbed().eval(),
        torch.zeros(1, SIDE, SIDE, CHANNELS),
        str(Path(__file__).with_name("pos_embed.onnx")),
        opset_version=18,
        input_names=["x"],
        output_names=["y"],
        dynamo=False,
        do_constant_folding=False,
        training=torch.onnx.TrainingMode.EVAL,
    )
