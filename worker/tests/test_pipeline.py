"""run_job のテスト。ONNX は使わず FakeTracker で推論の契約だけを再現する。"""

import shutil
import subprocess
import warnings
from pathlib import Path

import numpy as np
import pytest

from cutout.compositor import LogoBadge, alpha_from_logits
from cutout.contract import NormalizedPoint, Prompt, RangeMs, WorkerJobRequest
from cutout.errors import InputTooLarge
from cutout.pipeline import run_job
from cutout.tracker import FrameResult
from cutout.video_io import probe
from tests.media import make_video

JOB = "job-1"
LOGO = Path(__file__).parent.parent / "cutout" / "assets" / "logo.png"


class FakeNotifier:
    def __init__(self):
        self.events: list[dict] = []
        self.finals: list[dict] = []

    def progress(self, event):
        self.events.append(event)

    def final(self, event):
        self.events.append(event)
        self.finals.append(event)
        return True


class FakeTransfer:
    def __init__(self, src: Path | None, head_size: int | None, out_dir: Path, download_raises_too_large=False):
        self._src, self._head, self._out_dir = src, head_size, out_dir
        self._download_raises_too_large = download_raises_too_large
        self.max_bytes: int | None = None
        self.uploaded: Path | None = None
        self.content_type: str | None = None
        self.downloaded = False

    def head_size(self, url):
        return self._head

    def download(self, url, dest, max_bytes):
        self.downloaded = True
        self.max_bytes = max_bytes
        if self._download_raises_too_large:
            raise InputTooLarge()
        shutil.copy(self._src, dest)

    def upload(self, url, src, content_type):
        self.uploaded = self._out_dir / "uploaded.mp4"
        shutil.copy(src, self.uploaded)
        self.content_type = content_type


class OneStep:
    """encode で何もせず、track で process を呼ぶ（推論を 2 工程に分けない偽のトラッカーの土台）。"""

    def encode(self, frame_rgb):
        return frame_rgb

    def track(self, encoded, points):
        return self.process(encoded, points)


class FakeTracker(OneStep):
    def __init__(self, present_pattern, raises):
        self._pattern, self._raises, self._i = present_pattern, raises, 0

    def process(self, frame_rgb, points):
        if self._raises:
            raise RuntimeError("boom")
        present = self._pattern[self._i] if self._i < len(self._pattern) else True
        # 1 枚目だけ points が渡される契約
        assert (points is not None) == (self._i == 0)
        self._i += 1
        return FrameResult(np.full((512, 512), 10.0, np.float32), present)


def request(range_ms, watermark=False, max_bytes=200 * 1024 * 1024, later_ms=()) -> WorkerJobRequest:
    """later_ms: 開始位置のほかに点を打つ時刻（元の動画の時刻）。"""
    pts = [NormalizedPoint(0.5, 0.5, "include")]
    prompts = [Prompt(range_ms[0], pts)] + [Prompt(t, pts) for t in later_ms]
    return WorkerJobRequest(
        job_id=JOB, input_url="http://in", output_url="http://out", range_ms=RangeMs(*range_ms),
        prompts=prompts, background_rgb=(0, 255, 0),
        watermark=watermark, max_input_bytes=max_bytes, callback_url="http://cb",
    )


def run(tmp_path, video=None, range_ms=(0, 1000), seconds=2, head_size=1000, first_present=True,
        present_pattern=None, tracker_raises=False, watermark=False):
    if video is None:
        video = make_video(tmp_path, fps=30, seconds=seconds, size=(320, 240), audio=True)
    pattern = present_pattern if present_pattern is not None else [first_present]
    totals: list[int] = []

    def make_tracker(total):
        totals.append(total)
        return FakeTracker(pattern, tracker_raises)

    transfer = FakeTransfer(video, head_size, tmp_path)
    notifier = FakeNotifier()
    run_job(request(range_ms, watermark), transfer, notifier, make_tracker, LogoBadge.load(LOGO), tmp_path / "work")
    assert len(notifier.finals) == 1
    transfer.totals = totals
    return notifier.events, transfer


def final(result):
    ev = result[0] if isinstance(result, tuple) else result
    return ev[-1]["phase"], ev[-1].get("code")


def bytes_file(tmp_path, data: bytes) -> Path:
    p = tmp_path / "bad.mp4"
    p.write_bytes(data)
    return p


def test_happy_path_emits_phases_and_uploads(tmp_path):
    ev, tr = run(tmp_path, range_ms=(0, 1000))
    phases = [e["phase"] for e in ev]
    assert phases[0] == "downloading"
    assert ev[-1] == {"job_id": JOB, "phase": "done", "frames": 30, "lost_frames": 0, "duration_ms": 1000}
    assert "finishing" in phases and phases.index("finishing") > phases.index("tracking")
    assert probe(tr.uploaded).has_audio
    assert tr.content_type == "video/mp4"
    assert tr.totals == [30]
    assert not (tmp_path / "work").exists()


def test_watermark_changes_output_frames(tmp_path):
    _, plain = run(tmp_path, range_ms=(0, 100))
    plain_bytes = plain.uploaded.read_bytes()
    _, marked = run(tmp_path, range_ms=(0, 100), watermark=True)
    assert marked.uploaded.read_bytes() != plain_bytes


def test_too_large(tmp_path):
    ev, tr = run(tmp_path, head_size=300 * 1024 * 1024)
    assert final(ev) == ("failed", "too_large")
    assert not tr.downloaded


def test_too_large_checked_after_download_when_head_unknown(tmp_path):
    video = make_video(tmp_path, fps=30, seconds=1, size=(320, 240), audio=False)
    transfer = FakeTransfer(video, None, tmp_path)
    notifier = FakeNotifier()
    req = request((0, 500), max_bytes=100)
    run_job(req, transfer, notifier, lambda t: FakeTracker([True], False), LogoBadge.load(LOGO), tmp_path / "work")
    assert final(notifier.events) == ("failed", "too_large")
    assert transfer.uploaded is None


def test_download_passes_max_bytes(tmp_path):
    _, tr = run(tmp_path, range_ms=(0, 100))
    assert tr.max_bytes == 200 * 1024 * 1024


def test_too_large_when_download_stops_midway(tmp_path):
    video = make_video(tmp_path, fps=30, seconds=1, size=(320, 240), audio=False)
    transfer = FakeTransfer(video, None, tmp_path, download_raises_too_large=True)
    notifier = FakeNotifier()
    run_job(request((0, 500)), transfer, notifier, lambda t: FakeTracker([True], False), LogoBadge.load(LOGO), tmp_path / "work")
    assert final(notifier.events) == ("failed", "too_large")
    assert transfer.uploaded is None


def test_unsupported(tmp_path):
    assert final(run(tmp_path, video=bytes_file(tmp_path, b"xx"))) == ("failed", "unsupported_video")


def test_start_beyond_duration(tmp_path):
    assert final(run(tmp_path, range_ms=(5000, 6000), seconds=2)) == ("failed", "range_out_of_bounds")


def test_end_slightly_beyond_duration_is_clamped(tmp_path):  # Review Focus 1
    ev, _ = run(tmp_path, range_ms=(1000, 2040), seconds=2)
    assert ev[-1]["phase"] == "done" and abs(ev[-1]["duration_ms"] - 1000) <= 40


def test_subject_not_found_on_first_frame(tmp_path):
    ev, tr = run(tmp_path, first_present=False)
    assert final(ev) == ("failed", "subject_not_found")
    assert tr.uploaded is None


def test_unexpected_exception_is_internal_error_and_workdir_removed(tmp_path):
    ev, _ = run(tmp_path, tracker_raises=True)
    assert final((ev, None)) == ("failed", "internal_error") and not (tmp_path / "work").exists()


def test_lost_frames_are_counted(tmp_path):
    ev, _ = run(tmp_path, present_pattern=[True, False, True], range_ms=(0, 100), seconds=1)
    assert ev[-1]["frames"] == 3 and ev[-1]["lost_frames"] == 1


def test_very_negative_logits_give_zero_alpha_without_warning():
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        alpha = alpha_from_logits(np.full((512, 512), -1024.0, np.float32), 64, 48)
    assert float(alpha.max()) < 1e-6


class BlobTracker(OneStep):
    """体（中央）は毎フレーム、左上の離れた塊は 2 枚目以降だけ出すトラッカー。"""

    def __init__(self):
        self._i = 0

    def process(self, frame_rgb, points):
        a = np.full((512, 512), -10.0, np.float32)
        a[100:400, 200:300] = 10.0  # 体
        if self._i > 0:
            a[10:60, 10:60] = 10.0  # 体から遠くに急に出た塊（隣の人の切れ端）
        self._i += 1
        return FrameResult(a, True)


def test_detached_blob_is_removed_after_first_frame(tmp_path, monkeypatch):
    import cutout.pipeline as pipeline

    monkeypatch.setattr(pipeline, "REMOVE_DETACHED_BLOBS", True)
    video = make_video(tmp_path, fps=30, seconds=1, size=(512, 512), audio=False)
    transfer = FakeTransfer(video, 1000, tmp_path)
    run_job(request((0, 1000)), transfer, FakeNotifier(), lambda total: BlobTracker(), LogoBadge.load(LOGO), tmp_path / "w")
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(transfer.uploaded), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    ).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 512, 512, 3).astype(int)
    def green(region):
        r, g, b = region.reshape(-1, 3).mean(axis=0)
        return g > 200 and r < 60 and b < 60
    assert green(frames[5, 15:55, 15:55])  # 離れた塊は消えて背景（緑）
    assert not green(frames[5, 150:350, 220:280])  # 体は残る



# ---- 複数フレームの点（仕様 2026-11-09 §4）----

from cutout.pipeline import prompt_frames  # noqa: E402


def test_prompt_frames_rounding_and_collision():
    a, b, c = ([NormalizedPoint(v, 0.5, "include")] for v in (0.1, 0.2, 0.3))
    prompts = [Prompt(1000, a), Prompt(4300, b), Prompt(4310, c), Prompt(11000, a)]
    # 4300 と 4310 は同じ 99 番（後のものを使う）。11000 は 300 番で total 以上なので捨てる
    assert prompt_frames(prompts, 1000, 30.0, 300) == {0: a, 99: c}


class RecordingTracker(OneStep):
    """受け取った points を記録し、absent_at の番号だけ被写体なしを返す。"""

    def __init__(self, absent_at=()):
        self.received, self._absent, self._i = [], set(absent_at), 0

    def process(self, frame_rgb, points):
        self.received.append(points)
        present = self._i not in self._absent
        self._i += 1
        return FrameResult(np.full((512, 512), 10.0, np.float32), present)


def run_with(tmp_path, tracker, later_ms):
    video = make_video(tmp_path, fps=30, seconds=1, size=(320, 240), audio=False)
    notifier = FakeNotifier()
    run_job(request((0, 1000), later_ms=later_ms), FakeTransfer(video, 1000, tmp_path), notifier,
            lambda total: tracker, LogoBadge.load(LOGO), tmp_path / "w")
    return notifier.finals[0]


def test_tracker_receives_points_on_prompted_frames(tmp_path):
    tr = RecordingTracker()
    run_with(tmp_path, tr, later_ms=(500,))
    given = [i for i, p in enumerate(tr.received) if p is not None]
    assert given == [0, 15]


def test_lost_on_later_prompted_frame_is_not_failure(tmp_path):
    final = run_with(tmp_path, RecordingTracker(absent_at={15}), later_ms=(500,))
    assert final["phase"] == "done" and final["lost_frames"] == 1


def test_blob_filter_also_cleans_prompted_frames(tmp_path, monkeypatch):
    import cutout.pipeline as pipeline

    monkeypatch.setattr(pipeline, "REMOVE_DETACHED_BLOBS", True)
    video = make_video(tmp_path, fps=30, seconds=1, size=(512, 512), audio=False)
    transfer = FakeTransfer(video, 1000, tmp_path)
    run_job(request((0, 1000), later_ms=(500,)), transfer, FakeNotifier(), lambda total: BlobTracker(),
            LogoBadge.load(LOGO), tmp_path / "w")
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(transfer.uploaded), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    ).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 512, 512, 3).astype(int)
    r, g, b = frames[15, 15:55, 15:55].reshape(-1, 3).mean(axis=0)
    assert g > 200 and r < 60 and b < 60  # 点を打ったフレームの離れた塊も消す（プレビューも同じ処理をする）


def test_prompt_frames_uses_the_frame_shown_at_that_time():
    """ブラウザは時刻 t を含むフレームを表示する（切り捨て）。round だと半分の位置で次のフレームになり、プレビューとずれる。"""
    pts = [NormalizedPoint(0.5, 0.5, "include")]
    start = 1000
    # 30fps: フレーム 1 は 1033.33〜1066.67ms。1050ms はフレーム 1（round だと 2）、1033ms はまだフレーム 0
    got = prompt_frames([Prompt(start, pts), Prompt(1050, pts)], start, 30.0, 300)
    assert sorted(got) == [0, 1]
    assert sorted(prompt_frames([Prompt(start, pts), Prompt(1066, pts)], start, 30.0, 300)) == [0, 1]
    # ちょうど境目（2000ms = フレーム 30）は浮動小数の誤差で 29 にしない
    assert sorted(prompt_frames([Prompt(start, pts), Prompt(2000, pts)], start, 30.0, 300)) == [0, 30]


# ---- 工程を重ねて動かす（cutout.stages）----

import threading  # noqa: E402

import cutout.pipeline as pipeline  # noqa: E402
from cutout.video_io import FfmpegError  # noqa: E402

WAIT_S = 5


class Clip:
    """ffmpeg の代わり: 番号を画素に入れたフレームを n 枚返す FrameReader と、受け取ったものを控える Mp4Writer。"""

    def __init__(self, monkeypatch, n=6, read_fails_at=None, write_fails_at=None):
        self.n, self.read_fails_at, self.write_fails_at = n, read_fails_at, write_fails_at
        self.read, self.written, self.closed = [], [], False
        self.second_frame_read = threading.Event()
        clip = self

        class Reader:
            def __init__(self, *a):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                pass

            def __iter__(self):
                return self

            def __next__(self):
                i = len(clip.read)
                if i == clip.read_fails_at:
                    raise FfmpegError("read")
                if i == clip.n:
                    raise StopIteration
                clip.read.append(i)
                if i == 1:
                    clip.second_frame_read.set()
                return np.full((240, 320, 3), i, np.uint8)

        class Writer:
            def __init__(self, out, *a):
                self._out = out

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                pass

            def write(self, frame):
                if len(clip.written) == clip.write_fails_at:
                    raise FfmpegError("write")
                clip.written.append(int(frame[120, 160, 0]))

            def close(self):
                clip.closed = True
                self._out.write_bytes(b"mp4")

        monkeypatch.setattr(pipeline, "FrameReader", Reader)
        monkeypatch.setattr(pipeline, "Mp4Writer", Writer)

    def run(self, tmp_path, tracker):
        video = make_video(tmp_path, fps=30, seconds=1, size=(320, 240), audio=False)
        transfer, notifier = FakeTransfer(video, 1000, tmp_path), FakeNotifier()
        run_job(request((0, 1000)), transfer, notifier, lambda total: tracker, LogoBadge.load(LOGO), tmp_path / "work")
        assert len(notifier.finals) == 1
        assert not (tmp_path / "work").exists()
        assert [t.name for t in threading.enumerate() if t.name.startswith("stage-")] == []
        if notifier.finals[0]["phase"] != "done":
            assert transfer.uploaded is None
        return notifier


def test_frames_are_written_in_order(tmp_path, monkeypatch):
    clip = Clip(monkeypatch, n=20)
    ev = clip.run(tmp_path, RecordingTracker()).events
    assert clip.written == list(range(20)) and clip.closed
    assert (ev[-1]["phase"], ev[-1]["frames"]) == ("done", 20)
    progress = [e["progress"] for e in ev if e["phase"] == "tracking"]
    assert progress == [min(1.0, i / 30) for i in range(1, 21)]  # 書き出した枚数ぶんだけ、順に進む


def test_tracks_and_encodes_the_next_frame_while_this_one_is_in_progress(tmp_path, monkeypatch):
    """1 枚目の追跡中に 2 枚目のエンコードが、1 枚目の合成中に 2 枚目の追跡が進む（1 列に並べると、ここで時間切れになる）。"""
    clip = Clip(monkeypatch)
    second_encoded, second_tracked = threading.Event(), threading.Event()
    overlapped = []

    class Tracker:
        def __init__(self):
            self._encoded = self._tracked = 0

        def encode(self, frame):
            self._encoded += 1
            if self._encoded == 2:
                second_encoded.set()
            return frame

        def track(self, encoded, points):
            if self._tracked == 0:
                overlapped.append(second_encoded.wait(WAIT_S))
            self._tracked += 1
            if self._tracked == 2:
                second_tracked.set()
            return FrameResult(np.full((512, 512), 10.0, np.float32), True)

    real, first = pipeline.composite, []

    def slow_first_composite(*a):
        if not first:
            first.append(1)
            overlapped.append(second_tracked.wait(WAIT_S))
        return real(*a)

    monkeypatch.setattr(pipeline, "composite", slow_first_composite)
    assert clip.run(tmp_path, Tracker()).finals[0]["phase"] == "done"
    assert overlapped == [True, True]
    assert clip.written == list(range(6))


def test_read_error_in_the_middle_is_internal_error(tmp_path, monkeypatch):
    clip = Clip(monkeypatch, read_fails_at=3)
    assert final(clip.run(tmp_path, RecordingTracker()).events) == ("failed", "internal_error")
    assert clip.written == [0, 1, 2]  # 前のフレームは先に全部書かれる（1 列に並べたときと同じ）


def test_read_error_on_the_first_frame_is_unsupported_video(tmp_path, monkeypatch):
    clip = Clip(monkeypatch, read_fails_at=0)
    assert final(clip.run(tmp_path, RecordingTracker()).events) == ("failed", "unsupported_video")


def test_no_frames_is_range_out_of_bounds(tmp_path, monkeypatch):
    assert final(Clip(monkeypatch, n=0).run(tmp_path, RecordingTracker()).events) == ("failed", "range_out_of_bounds")


def test_missing_subject_wins_over_a_later_read_error(tmp_path, monkeypatch):
    """2 枚目の読み込みが先に失敗していても、1 枚目に被写体がいなければ subject_not_found（1 列に並べたときと同じ）。"""
    clip = Clip(monkeypatch, read_fails_at=1)
    assert final(clip.run(tmp_path, RecordingTracker(absent_at={0})).events) == ("failed", "subject_not_found")
    assert clip.written == []


@pytest.mark.parametrize("step", ["encode", "track"])
def test_inference_error_in_the_middle_is_internal_error(tmp_path, monkeypatch, step):
    clip = Clip(monkeypatch)

    class Broken(RecordingTracker):
        calls = 0

        def _maybe_fail(self, name):
            if name == step:
                self.calls += 1
                if self.calls == 4:
                    raise RuntimeError("boom")

        def encode(self, frame):
            self._maybe_fail("encode")
            return super().encode(frame)

        def track(self, encoded, points):
            self._maybe_fail("track")
            return super().track(encoded, points)

    assert final(clip.run(tmp_path, Broken()).events) == ("failed", "internal_error")
    assert clip.written == [0, 1, 2]


def test_compositing_error_in_the_middle_is_internal_error(tmp_path, monkeypatch):
    clip = Clip(monkeypatch)
    real, calls = pipeline.composite, []

    def broken(*a):
        calls.append(1)
        if len(calls) == 4:
            raise RuntimeError("boom")
        return real(*a)

    monkeypatch.setattr(pipeline, "composite", broken)
    assert final(clip.run(tmp_path, RecordingTracker()).events) == ("failed", "internal_error")
    assert clip.written == [0, 1, 2]


def test_write_error_in_the_middle_is_internal_error(tmp_path, monkeypatch):
    clip = Clip(monkeypatch, n=30, write_fails_at=3)
    assert final(clip.run(tmp_path, RecordingTracker()).events) == ("failed", "internal_error")
    assert len(clip.read) < 30  # 書けなくなったら、残りのフレームは処理しない
