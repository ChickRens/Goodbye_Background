"""ジョブ全体の処理: ダウンロード → デコード → 推論 → 合成 → エンコード → アップロード → 通知。

フレームは 1 枚ずつ流し、全フレームをメモリに溜めない（工程の間に置くのは AHEAD 枚まで）。
読み込み・画像エンコード・追跡・合成・書き出しは別々のスレッドで重ねて進める（rendered_frames）。
run_job は例外を外に出さず、最後に必ず final 通知を 1 回送り、作業ディレクトリを消す。
"""

from __future__ import annotations

import logging
import math
import shutil
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from cutout.compositor import LogoBadge, alpha_from_logits, composite, shrink_edge
from cutout.contract import (
    FailureCode,
    NormalizedPoint,
    Prompt,
    WorkerJobRequest,
    event_done,
    event_downloading,
    event_failed,
    event_finishing,
    event_tracking,
)
from cutout.errors import InputTooLarge
from cutout.notifier import Notifier
from cutout.postprocess import keep_largest_region

# いちばん大きい塊だけを残す後処理（cutout/postprocess.py）を本番でかけるか（2026-11-11 に有効化。オーナー判断）。
# プレビュー（Rust）は常にかけるので、False にするならプレビューも外す
REMOVE_DETACHED_BLOBS = True
from cutout.stages import InBackground
from cutout.tracker import FrameResult
from cutout.video_io import (
    MAX_FRAMES,
    FfmpegError,
    FrameReader,
    Mp4Writer,
    UnsupportedVideo,
    output_geometry,
    probe,
)

logger = logging.getLogger(__name__)

CONTENT_TYPE = "video/mp4"
AHEAD = 2  # 工程の間に先に作っておくフレームの数。1 枚の遅れを隠せれば足りる（増やすとメモリだけ増える）


class Transfer(Protocol):
    def head_size(self, url: str) -> int | None: ...

    def download(self, url: str, dest: Path, max_bytes: int) -> None:
        """url を dest に保存する。max_bytes を超えた時点で止めて InputTooLarge を投げる。"""
        ...

    def upload(self, url: str, src: Path, content_type: str) -> None: ...


class _Failure(Exception):
    """失敗コードが決まっている中断。"""

    def __init__(self, code: FailureCode):
        super().__init__(code)
        self.code = code


class Tracker(Protocol):
    """1 フレームを 2 工程で処理するトラッカー（本番は tracker_variants.VariantTracker）。

    encode は前後のフレームに依存しない（追跡中のフレームより先に、別のスレッドで呼ぶ）。
    track はフレームの順に呼ぶ。points は点を打ったフレームだけ渡す。
    """

    def encode(self, frame_rgb: np.ndarray) -> Any: ...

    def track(self, encoded: Any, points: list[NormalizedPoint] | None) -> FrameResult: ...


def prompt_frames(
    prompts: list[Prompt], start_ms: int, fps: float, total: int
) -> dict[int, list[NormalizedPoint]]:
    """prompts をフレーム番号（floor((time_ms - start_ms) * fps / 1000)）に割り当てる。

    ブラウザはその時刻を含むフレームを表示する（= 切り捨て）。round にすると半分の位置で次のフレームになり、
    プレビュー（利用者が見て点を打った画像）と出力がずれる。境目ちょうどの時刻が浮動小数の誤差で前のフレームに
    ならないよう、わずかに足してから切り捨てる。

    同じ番号になったら後の prompt を使う（ログに残す）。total 以上の番号は捨てる（範囲の終わり近くの指定）。
    """
    out: dict[int, list[NormalizedPoint]] = {}
    for p in prompts:
        k = math.floor((p.time_ms - start_ms) * fps / 1000 + 1e-6)
        if not (0 <= k < total):
            logger.info("点の指定がフレームの範囲外なので使わない (time_ms=%s, frame=%s, total=%s)", p.time_ms, k, total)
            continue
        if k in out:
            logger.info("点の指定が同じフレーム %s になったので後のものを使う (time_ms=%s)", k, p.time_ms)
        out[k] = p.points
    return out


@contextmanager
def rendered_frames(
    reader: Iterable[np.ndarray],
    tracker: Tracker,
    prompts: dict[int, list[NormalizedPoint]],
    background_rgb: tuple[int, int, int],
    logo: LogoBadge | None,
    times_ms: dict[str, list[float]] | None = None,
) -> Iterator[Iterator[tuple[np.ndarray, bool]]]:
    """(合成したフレーム, 被写体がいたか) を順に返すイテレータを用意する。工程ごとに 1 スレッドで重ねて進める。

    出力と失敗のしかたは、1 フレームずつ全工程を通したときと同じ（cutout.stages）。logo=None ならロゴなし。
    times_ms を渡すと工程ごとの 1 フレームの時間（ミリ秒）を足していく（計測用。worker/measure/measure_app.py）。
    """

    def timed(stage: str, f: Callable, *args):
        t = time.perf_counter()
        result = f(*args)
        if times_ms is not None:
            times_ms.setdefault(stage, []).append((time.perf_counter() - t) * 1000)
        return result

    def read():
        it = iter(reader)
        first = True
        while True:
            try:
                frame = timed("decode", next, it)
            except StopIteration:
                return
            except FfmpegError:
                if first:
                    raise _Failure("unsupported_video") from None  # 入力が読めない
                raise
            first = False
            yield frame

    def encode(frames):
        for frame in frames:
            yield frame, timed("encode", tracker.encode, frame)

    def track(encoded_frames):
        for i, (frame, encoded) in enumerate(encoded_frames):
            result = timed("track", tracker.track, encoded, prompts.get(i))
            if i == 0 and not result.object_present:
                raise _Failure("subject_not_found")
            yield frame, result

    def compose(tracked_frames):
        for frame, result in tracked_frames:
            yield timed("composite", _compose, frame, result, background_rgb, logo), result.object_present

    # 内側（後ろの工程）から順に閉じる
    with (
        InBackground("read", read(), AHEAD) as frames,
        InBackground("encode", encode(frames), AHEAD) as encoded,
        InBackground("track", track(encoded), AHEAD) as tracked,
        InBackground("compose", compose(tracked), AHEAD) as composed,
    ):
        yield composed


def _compose(
    frame: np.ndarray, result: FrameResult, background_rgb: tuple[int, int, int], logo: LogoBadge | None
) -> np.ndarray:
    alpha = None
    if result.object_present:
        height, width = frame.shape[:2]
        # 縁を縮めて滑らかにし、いちばん大きい塊（体）以外を消す。プレビューも同じ処理なので全部のフレームにかける
        alpha = shrink_edge(alpha_from_logits(result.high_res_logits, width, height))
        if REMOVE_DETACHED_BLOBS:
            alpha = keep_largest_region(alpha)
    composed = composite(frame, alpha, background_rgb)
    return composed if logo is None else logo.apply(composed)


def run_job(
    req: WorkerJobRequest,
    transfer: Transfer,
    notifier: Notifier,
    make_tracker: Callable[[int], Tracker],
    logo: LogoBadge,
    workdir: Path,
) -> None:
    try:
        workdir.mkdir(parents=True, exist_ok=True)
        result = _process(req, transfer, notifier, make_tracker, logo, workdir)
    except _Failure as f:
        result = event_failed(req.job_id, f.code)
    except UnsupportedVideo:
        result = event_failed(req.job_id, "unsupported_video")
    except Exception:
        logger.exception("ジョブが想定外のエラーで失敗 (job_id=%s)", req.job_id)
        result = event_failed(req.job_id, "internal_error")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    try:
        notifier.final(result)
    except Exception:
        logger.exception("final 通知に失敗 (job_id=%s)", req.job_id)


def _process(req, transfer, notifier, make_tracker, logo, workdir) -> dict:
    notifier.progress(event_downloading(req.job_id))
    size = transfer.head_size(req.input_url)
    if size is not None and size > req.max_input_bytes:
        raise _Failure("too_large")

    src = workdir / "input"
    out = workdir / "output.mp4"
    try:
        transfer.download(req.input_url, src, req.max_input_bytes)
    except InputTooLarge:
        raise _Failure("too_large") from None
    # HttpTransfer は読みながら止めるが、上限を守らない Transfer の実装に備えた二重の確認
    if src.stat().st_size > req.max_input_bytes:
        raise _Failure("too_large")

    info = probe(src)
    start_ms = req.range_ms.start
    if start_ms >= info.duration_ms:
        raise _Failure("range_out_of_bounds")
    end_ms = min(req.range_ms.end, info.duration_ms)  # 末尾を少し超える指定は切り詰める

    width, height, fps = output_geometry(info)
    total = max(1, min(MAX_FRAMES, round((end_ms - start_ms) / 1000 * fps)))
    tracker = make_tracker(total)
    prompts = prompt_frames(req.prompts, start_ms, fps, total)

    frames = lost = 0
    with (
        FrameReader(src, start_ms, end_ms, width, height, fps, info.is_hdr) as reader,
        Mp4Writer(out, width, height, fps, src if info.has_audio else None, start_ms, end_ms) as writer,
        rendered_frames(reader, tracker, prompts, req.background_rgb, logo if req.watermark else None) as rendered,
    ):
        for composed, object_present in rendered:
            writer.write(composed)
            frames += 1
            lost += not object_present
            notifier.progress(event_tracking(req.job_id, min(1.0, frames / total)))
        if frames == 0:
            raise _Failure("range_out_of_bounds")
        notifier.progress(event_finishing(req.job_id))
        writer.close()

    transfer.upload(req.output_url, out, CONTENT_TYPE)
    return event_done(req.job_id, frames, lost, round(frames / fps * 1000))
