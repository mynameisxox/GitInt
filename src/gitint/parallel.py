"""Network calls and git commands run side by side, their results used in the
same order as if they had run one after another: what a run finds, and the
order it finds it in, stay the same."""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from typing import Callable, Iterable, Iterator, TypeVar

T = TypeVar("T")
R = TypeVar("R")

API_WORKERS = 8  # GitHub API calls at once, well under its limit on concurrent requests


def workers_for(api) -> int:
    """Without a token (60 requests an hour), calls stay one at a time: when the
    limit runs out mid-run, the same calls fail as before."""
    return API_WORKERS if api.token else 1


def ordered(fn: Callable[[T], R], items: Iterable[T], workers: int) -> "Ordered[R]":
    """`fn` over `items` in threads, started now, yielded in `items`' order. An
    exception is raised where its item comes. With one worker, each call runs
    when its result is asked for, as a plain loop would."""
    return Ordered(fn, list(items), workers)


class Ordered(Iterator[R]):
    """See `ordered`. `close()` (also on leaving a `with`) drops the calls not
    started and waits for the running ones."""

    def __init__(self, fn: Callable[[T], R], items: list[T], workers: int):
        self._fn, self._items, self._next = fn, items, 0
        self._pool = self._futures = None
        if workers > 1 and len(items) > 1:
            self._pool = ThreadPoolExecutor(max_workers=min(workers, len(items)))
            self._futures = [self._pool.submit(fn, item) for item in items]

    def __next__(self) -> R:
        if self._next >= len(self._items):
            self.close()
            raise StopIteration
        i, self._next = self._next, self._next + 1
        if self._futures is None:
            return self._fn(self._items[i])
        try:
            return self._futures[i].result()
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        if self._pool is not None:
            self._pool.shutdown(wait=True, cancel_futures=True)
            self._pool = None

    def __enter__(self) -> "Ordered[R]":
        return self

    def __exit__(self, *exc) -> None:
        self.close()


class Background:
    """Calls started now, their results picked up later, in any order. With one
    worker, each call runs when its result is asked for, as before."""

    def __init__(self, workers: int):
        self._pool = ThreadPoolExecutor(max_workers=workers) if workers > 1 else None

    def submit(self, fn: Callable[..., R], *args, **kwargs) -> "Callable[[], R]":
        if self._pool is None:
            return lambda: fn(*args, **kwargs)
        future: Future = self._pool.submit(fn, *args, **kwargs)
        return future.result

    def __enter__(self) -> "Background":
        return self

    def __exit__(self, *exc) -> None:
        if self._pool is not None:
            self._pool.shutdown(wait=True, cancel_futures=True)
