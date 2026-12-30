"""工程を別スレッドで先に進める部品。

動画の処理は「読み込み → 推論 → 合成 → 書き出し」の順で、前は 1 フレームずつ全部の工程を通していた。
そのため GPU が推論していない間（合成や書き出しの間）は GPU が遊んでいた。工程ごとに InBackground で包むと、
次の工程が今のフレームを処理している間に、前の工程が次のフレームを進める。

結果は 1 スレッドで順に処理したときと同じになる:
- 要素の順番は変わらない（1 工程 1 スレッド）
- 例外は「その要素の番」で受け取る側に出る。前の要素は先に全部渡る。失敗コードの決まり方が変わらない

numpy / OpenCV / onnxruntime / パイプの読み書きは計算中・待ち時間に GIL を放すので、スレッドで足りる。
"""

from __future__ import annotations

import threading
from collections import deque
from collections.abc import Iterable, Iterator
from typing import Generic, TypeVar

T = TypeVar("T")


class InBackground(Generic[T], Iterator[T]):
    """source を別スレッドで回し、ahead 個まで先に作っておくイテレータ。with で使う（抜けるとスレッドを止めて待つ）。

    つなぐときは、内側（前の工程）の with を先に書く。抜ける順番が後ろの工程からになり、待ち合わせで止まらない。
    """

    def __init__(self, name: str, source: Iterable[T], ahead: int = 1):
        self._source = source
        self._ahead = ahead
        self._ready: deque[T] = deque()
        self._error: BaseException | None = None
        self._finished = False  # source を最後まで回した（または例外で終わった）
        self._stopped = False  # 受け取る側がもう要らない
        self._cond = threading.Condition()
        self._thread = threading.Thread(target=self._run, name=f"stage-{name}", daemon=True)

    def _run(self) -> None:
        error: BaseException | None = None
        try:
            try:
                for item in self._source:
                    with self._cond:
                        self._cond.wait_for(lambda: self._stopped or len(self._ready) < self._ahead)
                        if self._stopped:
                            break
                        self._ready.append(item)
                        self._cond.notify_all()
            finally:
                close = getattr(self._source, "close", None)
                if close is not None:
                    close()
        except BaseException as e:  # 受け取る側のスレッドで投げ直す
            error = e
        with self._cond:
            self._error = error
            self._finished = True
            self._cond.notify_all()

    def __iter__(self) -> InBackground[T]:
        return self

    def __next__(self) -> T:
        with self._cond:
            self._cond.wait_for(lambda: self._ready or self._finished)
            if self._ready:
                item = self._ready.popleft()
                self._cond.notify_all()
                return item
            if self._error is not None:
                raise self._error
            raise StopIteration

    def __enter__(self) -> InBackground[T]:
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        with self._cond:
            self._stopped = True
            self._cond.notify_all()
        self._thread.join()
