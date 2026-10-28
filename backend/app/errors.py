from typing import Any


class AppError(Exception):
    """An expected, user-facing error. Rendered as {detail, code, ...} JSON."""

    def __init__(self, status_code: int, code: str, message: str, **extra: Any):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.extra = extra
