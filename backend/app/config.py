from functools import lru_cache
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent

# Values shipped in .env.example. A copied-but-unedited file must not start the server,
# because anyone reading the repository would know the signing key.
PLACEHOLDER_PREFIX = "replace-with"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Database
    mongo_uri: str = "mongodb://localhost:27017"
    mongo_db_name: str = "attendance_system"
    mongo_server_timeout_ms: int = 5000

    # Authentication
    jwt_secret: str = ""
    jwt_algorithm: str = "HS256"
    # Short-lived access token (sent in the Authorization header, kept only in memory by the
    # web app) plus a refresh token in an HttpOnly cookie that renews it in the background.
    access_token_ttl_minutes: int = 15
    # A sign-in lasts at most this many days; then the person signs in again.
    refresh_token_days: int = 7
    # Set true in production (HTTPS). The refresh cookie is then sent only over HTTPS.
    cookie_secure: bool = False
    login_attempts_per_minute: int = 10
    refresh_attempts_per_minute: int = 60
    punch_attempts_per_minute: int = 20

    # Sensitive data
    aadhaar_pepper: str = ""

    # Web
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    app_timezone: str = "Asia/Kolkata"
    # Production: path to the built frontend (frontend/dist). When set, the backend
    # serves the web app itself, so browser and API share one origin (no CORS needed).
    serve_frontend_dir: Path | None = None

    # Uploads
    upload_dir: Path = BACKEND_DIR / "storage" / "uploads"
    max_upload_mb: int = 5
    image_max_side: int = 1024

    # Face recognition
    face_model: str = "Facenet512"
    face_detector: str = "mtcnn"
    face_distance_metric: str = "cosine"
    face_threshold: float = 0.30
    face_min_secondary_area_ratio: float = 0.20
    face_warmup: bool = True
    # Face processing runs one image at a time. A request waits at most this long for its
    # turn before getting a "busy, try again" answer instead of hanging.
    face_queue_timeout_seconds: int = 30
    # Multi-person (group) attendance. See README "Group attendance" for calibration.
    # A face is identified only if its best match is within FACE_THRESHOLD AND at least
    # FACE_AMBIGUITY_MARGIN closer than the next-best employee.
    face_ambiguity_margin: float = 0.05
    face_max_per_frame: int = 10
    face_min_size_px: int = 48
    face_min_detection_confidence: float = 0.90
    # How long a punch request's result is kept so a retried request returns it instead of
    # punching again (Idempotency-Key header).
    idempotency_retention_hours: int = 24
    # DeepFace's built-in MiniFASNet anti-spoofing check. Needs PyTorch
    # (requirements-antispoof.txt). Off by default; see README "Anti-spoofing".
    face_anti_spoofing: bool = False

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024


SUPPORTED_METRICS = {"cosine", "euclidean_l2"}


def validate_settings(settings: Settings) -> Settings:
    """Fail fast with a readable message instead of running with an unsafe configuration."""
    problems: list[str] = []
    if len(settings.jwt_secret) < 32 or settings.jwt_secret.startswith(PLACEHOLDER_PREFIX):
        problems.append(
            "JWT_SECRET must be a random value of at least 32 characters "
            "(the .env.example placeholder is not accepted)."
        )
    if len(settings.aadhaar_pepper) < 16 or settings.aadhaar_pepper.startswith(PLACEHOLDER_PREFIX):
        problems.append(
            "AADHAAR_PEPPER must be a random value of at least 16 characters "
            "(the .env.example placeholder is not accepted)."
        )
    if not 5 <= settings.access_token_ttl_minutes <= 60:
        problems.append("ACCESS_TOKEN_TTL_MINUTES must be between 5 and 60.")
    if not 1 <= settings.refresh_token_days <= 30:
        problems.append("REFRESH_TOKEN_DAYS must be between 1 and 30.")
    if not 5 <= settings.face_queue_timeout_seconds <= 120:
        problems.append("FACE_QUEUE_TIMEOUT_SECONDS must be between 5 and 120.")
    if not 0 <= settings.face_ambiguity_margin <= 0.5:
        problems.append("FACE_AMBIGUITY_MARGIN must be between 0 and 0.5.")
    if not 1 <= settings.face_max_per_frame <= 30:
        problems.append("FACE_MAX_PER_FRAME must be between 1 and 30.")
    if not 16 <= settings.face_min_size_px <= 512:
        problems.append("FACE_MIN_SIZE_PX must be between 16 and 512.")
    if not 0 <= settings.face_min_detection_confidence <= 1:
        problems.append("FACE_MIN_DETECTION_CONFIDENCE must be between 0 and 1.")
    if not 1 <= settings.idempotency_retention_hours <= 168:
        problems.append("IDEMPOTENCY_RETENTION_HOURS must be between 1 and 168.")
    if settings.face_distance_metric not in SUPPORTED_METRICS:
        problems.append(f"FACE_DISTANCE_METRIC must be one of {sorted(SUPPORTED_METRICS)}.")
    try:
        ZoneInfo(settings.app_timezone)
    except (ZoneInfoNotFoundError, ValueError):
        problems.append(f"APP_TIMEZONE '{settings.app_timezone}' is not a valid IANA timezone (e.g. Asia/Kolkata).")
    if "*" in settings.cors_origin_list:
        problems.append("CORS_ORIGINS must list exact origins; '*' is not allowed.")
    if problems:
        raise RuntimeError("Invalid configuration in backend/.env:\n  - " + "\n  - ".join(problems))

    if not settings.upload_dir.is_absolute():
        settings.upload_dir = (BACKEND_DIR / settings.upload_dir).resolve()
    if settings.serve_frontend_dir is not None and not settings.serve_frontend_dir.is_absolute():
        settings.serve_frontend_dir = (BACKEND_DIR / settings.serve_frontend_dir).resolve()
    return settings


@lru_cache
def get_settings() -> Settings:
    return validate_settings(Settings())
