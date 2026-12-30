"""工程を別スレッドで先に進める InBackground のテスト。"""

import threading
import time

import pytest

from cutout.stages import InBackground


def alive_workers() -> list[str]:
    return [t.name for t in threading.enumerate() if t.name.startswith("stage-")]


@pytest.fixture(autouse=True)
def no_thread_is_left():
    yield
    assert alive_workers() == []


def test_items_come_out_in_order_even_if_the_source_is_uneven():
    def source():
        for i in range(50):
            if i % 7 == 0:
                time.sleep(0.002)
            yield i

    with InBackground("t", source(), ahead=3) as stage:
        assert list(stage) == list(range(50))


def test_source_runs_while_the_consumer_is_busy():
    """受け取る側が 1 つ目を持っている間に、次の要素が作られている（= 重なって動く）。"""
    second_made = threading.Event()

    def source():
        yield 0
        second_made.set()
        yield 1

    with InBackground("t", source(), ahead=1) as stage:
        assert next(stage) == 0
        assert second_made.wait(5)


def test_source_does_not_run_ahead_without_limit():
    """溜めるのは ahead 個 + 作りかけの 1 個まで（フレームを全部メモリに溜めない）。"""
    made = []

    def source():
        for i in range(100):
            made.append(i)
            yield i

    with InBackground("t", source(), ahead=2) as stage:
        assert next(stage) == 0
        time.sleep(0.2)
        assert len(made) <= 1 + 2 + 1


def test_exception_is_raised_after_the_items_before_it():
    def source():
        yield 0
        yield 1
        raise RuntimeError("boom")

    with InBackground("t", source(), ahead=5) as stage:
        assert [next(stage), next(stage)] == [0, 1]
        with pytest.raises(RuntimeError, match="boom"):
            next(stage)


def test_leaving_early_stops_a_source_that_is_waiting_for_room():
    closed = threading.Event()

    def source():
        try:
            i = 0
            while True:
                yield i
                i += 1
        finally:
            closed.set()  # ジェネレータの後始末（ffmpeg を閉じる等）も走る

    with InBackground("t", source(), ahead=1) as stage:
        next(stage)
    assert closed.is_set()


def test_leaving_early_stops_the_whole_chain():
    def source():
        while True:
            yield 1

    with (
        InBackground("a", source(), ahead=1) as a,
        InBackground("b", (x + 1 for x in a), ahead=1) as b,
        InBackground("c", (x + 1 for x in b), ahead=1) as c,
    ):
        assert next(c) == 3


def test_exception_in_the_first_stage_passes_through_the_chain():
    def source():
        yield 1
        raise ValueError("first stage")

    with InBackground("a", source(), ahead=1) as a, InBackground("b", (x * 10 for x in a), ahead=1) as b:
        assert next(b) == 10
        with pytest.raises(ValueError, match="first stage"):
            next(b)


def test_next_after_the_end_does_not_hang():
    with InBackground("t", iter([1]), ahead=1) as stage:
        assert list(stage) == [1]
        assert list(stage) == []
