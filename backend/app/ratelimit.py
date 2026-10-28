import threading
import time
from collections import defaultdict, deque
from functools import lru_cache

from app.config import get_settings
from app.errors import AppError


class SlidingWindowLimiter:
    """In-memory sliding-window limiter. Per process only; use a shared store
    (e.g. Redis) if you run several backend workers."""

    def __init__(self, limit: int, window_seconds: float = 60.0):
        self.limit = limit
        self.window = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            hits = self._hits[key]
            while hits and now - hits[0] > self.window:
                hits.popleft()
            if len(hits) >= self.limit:
                return False
            hits.append(now)
            return True

    def check(self, key: str, message: str) -> None:
        if not self.allow(key):
            raise AppError(429, "RATE_LIMITED", message)


@lru_cache
def get_login_limiter() -> SlidingWindowLimiter:
    return SlidingWindowLimiter(get_settings().login_attempts_per_minute)


@lru_cache
def get_refresh_limiter() -> SlidingWindowLimiter:
    return SlidingWindowLimiter(get_settings().refresh_attempts_per_minute)


@lru_cache
def get_punch_limiter() -> SlidingWindowLimiter:
    return SlidingWindowLimiter(get_settings().punch_attempts_per_minute)
