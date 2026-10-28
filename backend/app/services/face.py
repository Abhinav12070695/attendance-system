"""Face representation and verification.

DeepFace produces an embedding (a vector) for each face. Verification computes
the distance between the stored embedding and a fresh probe embedding and
accepts the match when the distance is at or below FACE_THRESHOLD.

Ordinary face matching does NOT detect spoofing (a printed photo or a screen
can match). FACE_ANTI_SPOOFING=true adds DeepFace's MiniFASNet presentation-attack
check, which needs PyTorch. It reduces, but does not eliminate, spoofing risk;
see README "Anti-spoofing"."""

import importlib.util
import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Protocol

import numpy as np

from app.config import get_settings
from app.errors import AppError
from app.utils_time import utcnow

logger = logging.getLogger(__name__)


@dataclass
class DetectedFace:
    """One face found by the detector, in pixel coordinates of the analysed image.

    `embedding` is None for detection-only calls. `is_real` is None unless the
    anti-spoofing check ran."""

    x: int
    y: int
    w: int
    h: int
    confidence: float
    embedding: list[float] | None = None
    is_real: bool | None = None


class FaceEngine(Protocol):
    """Interface used by the rest of the app. Swap the implementation to change models."""

    model_name: str

    def represent(self, rgb_image: np.ndarray) -> list[float]:
        """Embedding of the ONE person in the photo (rejects no face / several people)."""
        ...

    def analyze_faces(self, rgb_image: np.ndarray) -> list[DetectedFace]:
        """Every detected face with its embedding, from one detection + representation pass."""
        ...

    def detect_faces(self, rgb_image: np.ndarray) -> list[DetectedFace]:
        """Every detected face, boxes only (cheaper; used for the preview overlay)."""
        ...


NOT_INSTALLED_MSG = (
    "Face recognition is not installed on the server. "
    "Install backend/requirements-face.txt (see the README) and restart the backend."
)


NO_FACE_MSG = "No face detected. Position your face inside the camera frame, in good light."
MULTIPLE_FACES_MSG = "Multiple people detected. Please ensure only one person is visible."
ENGINE_ERROR_MSG = "Face processing is temporarily unavailable. Please try again."

ANTISPOOF_NOT_INSTALLED_MSG = (
    "Anti-spoofing is enabled but PyTorch is not installed on the server. "
    "Install backend/requirements-antispoof.txt or set FACE_ANTI_SPOOFING=false."
)
SPOOF_MSG = (
    "The photo looks like a picture of a photo or a screen, not a live person. "
    "Attendance was not recorded. Take a new photo of the employee directly."
)


def _is_no_face_error(err: Exception) -> bool:
    """DeepFace raises ValueError both for "no face found" and for other problems (e.g. a model
    weight download failing). Only the former may be reported to the user as "no face"."""
    return "could not be detected" in str(err).lower()


def deepface_installed() -> bool:
    return importlib.util.find_spec("deepface") is not None


def torch_installed() -> bool:
    return importlib.util.find_spec("torch") is not None


class DeepFaceEngine:
    def __init__(self) -> None:
        settings = get_settings()
        self.model_name = settings.face_model
        self.detector = settings.face_detector
        self._deepface: Any = None  # imported lazily: TensorFlow is slow to load
        # One image at a time: avoids racing model initialisation and memory spikes
        # when several punches arrive together.
        self._lock = threading.Lock()
        self.ready = False

    @contextmanager
    def _slot(self) -> Iterator[None]:
        """Wait (bounded) for the single face-processing slot. Requests run in FastAPI's worker
        threads, so waiting here never blocks the event loop; the timeout stops a queue of
        punches from hanging indefinitely behind a slow image."""
        if not self._lock.acquire(timeout=get_settings().face_queue_timeout_seconds):
            if not self.ready:
                raise AppError(
                    503, "FACE_ENGINE_LOADING", "The face models are still loading. Try again in a minute."
                )
            raise AppError(503, "FACE_BUSY", "The face service is busy. Wait a few seconds and try again.")
        try:
            yield
        finally:
            self._lock.release()

    def _module(self) -> Any:
        if self._deepface is None:
            try:
                from deepface import DeepFace  # deliberate lazy import
            except ImportError:
                raise AppError(503, "FACE_ENGINE_NOT_INSTALLED", NOT_INSTALLED_MSG) from None
            self._deepface = DeepFace
        return self._deepface

    def warm_up(self) -> None:
        """Load the recognition and detection models so the first real request is fast."""
        blank = np.zeros((224, 224, 3), dtype=np.uint8)
        with self._lock:  # startup: wait as long as needed
            self._module().represent(
                img_path=blank,
                model_name=self.model_name,
                detector_backend=self.detector,
                enforce_detection=False,
            )
            self.ready = True

    def represent(self, rgb_image: np.ndarray) -> list[float]:
        # DeepFace expects BGR arrays (OpenCV convention).
        bgr = np.ascontiguousarray(rgb_image[:, :, ::-1])
        try:
            with self._slot():
                results = self._module().represent(
                    img_path=bgr,
                    model_name=self.model_name,
                    detector_backend=self.detector,
                    enforce_detection=True,
                    align=True,
                )
                self.ready = True
        except AppError:
            raise
        except ValueError as err:
            if not _is_no_face_error(err):
                logger.exception("Face engine failed while processing an image.")
                raise AppError(
                    503, "FACE_ENGINE_ERROR", "Face processing is temporarily unavailable. Please try again."
                ) from None
            raise AppError(422, "NO_FACE", NO_FACE_MSG) from None
        except Exception:
            logger.exception("Face engine failed while processing an image.")
            raise AppError(
                503,
                "FACE_ENGINE_ERROR",
                "Face processing is temporarily unavailable. Please try again.",
            ) from None

        embedding = select_single_face(results, get_settings().face_min_secondary_area_ratio)
        if get_settings().face_anti_spoofing:
            self.check_live(bgr)
        return embedding

    def analyze_faces(self, rgb_image: np.ndarray) -> list[DetectedFace]:
        """All faces with embeddings from ONE DeepFace.represent call (detector + model run once
        for the whole frame, not once per face)."""
        bgr = np.ascontiguousarray(rgb_image[:, :, ::-1])
        try:
            with self._slot():
                results = self._module().represent(
                    img_path=bgr,
                    model_name=self.model_name,
                    detector_backend=self.detector,
                    enforce_detection=True,
                    align=True,
                    # Bounded work: embeddings for at most one face more than allowed, which is
                    # enough to tell that the photo has too many faces (rejected by the caller).
                    max_faces=get_settings().face_max_per_frame + 1,
                )
                self.ready = True
                spoof = self._spoof_checks(bgr) if get_settings().face_anti_spoofing else None
        except AppError:
            raise
        except ValueError as err:
            if _is_no_face_error(err):
                return []
            logger.exception("Face engine failed while analysing a group photo.")
            raise AppError(503, "FACE_ENGINE_ERROR", ENGINE_ERROR_MSG) from None
        except Exception:
            logger.exception("Face engine failed while analysing a group photo.")
            raise AppError(503, "FACE_ENGINE_ERROR", ENGINE_ERROR_MSG) from None
        faces = [_to_detected(r, r.get("face_confidence", 0.0), with_embedding=True) for r in results]
        if spoof is not None:
            for face in faces:
                face.is_real = _match_liveness(face, spoof)
        return faces

    def detect_faces(self, rgb_image: np.ndarray) -> list[DetectedFace]:
        bgr = np.ascontiguousarray(rgb_image[:, :, ::-1])
        try:
            with self._slot():
                results = self._module().extract_faces(
                    img_path=bgr, detector_backend=self.detector, enforce_detection=False, align=False
                )
                self.ready = True
        except AppError:
            raise
        except Exception:
            logger.exception("Face detection failed.")
            raise AppError(503, "FACE_ENGINE_ERROR", ENGINE_ERROR_MSG) from None
        # With enforce_detection=False and no face, DeepFace returns the whole image at confidence 0.
        return [_to_detected(r, r.get("confidence", 0.0), with_embedding=False) for r in results if r.get("confidence", 0) > 0]

    def _spoof_checks(self, bgr: np.ndarray) -> list[tuple[DetectedFace, bool]]:
        """Liveness per detected face (caller holds the slot). Fails closed if PyTorch is missing."""
        if not torch_installed():
            raise AppError(503, "ANTI_SPOOFING_UNAVAILABLE", ANTISPOOF_NOT_INSTALLED_MSG)
        faces = self._module().extract_faces(
            img_path=bgr, detector_backend=self.detector, enforce_detection=False, align=True, anti_spoofing=True
        )
        return [(_to_detected(f, f.get("confidence", 0.0), with_embedding=False), bool(f.get("is_real"))) for f in faces]

    def check_live(self, bgr: np.ndarray) -> float:
        """Presentation-attack check on the main face. Raises AppError on a suspected spoof.

        Runs as a separate step (rather than DeepFace's represent(anti_spoofing=True)) because
        DeepFace reports spoofs with the same ValueError it uses for "no face", and a missing
        PyTorch install would otherwise be misreported as a detection failure."""
        if not torch_installed():
            raise AppError(503, "ANTI_SPOOFING_UNAVAILABLE", ANTISPOOF_NOT_INSTALLED_MSG)
        try:
            with self._slot():
                faces = self._module().extract_faces(
                    img_path=bgr,
                    detector_backend=self.detector,
                    enforce_detection=True,
                    align=True,
                    anti_spoofing=True,
                )
        except ValueError as err:
            if _is_no_face_error(err):
                raise AppError(422, "NO_FACE", NO_FACE_MSG) from None
            logger.exception("Anti-spoofing check failed to run.")
            raise AppError(503, "ANTI_SPOOFING_ERROR", "The liveness check could not run. Please try again.") from None
        except Exception:
            logger.exception("Anti-spoofing check failed to run.")
            raise AppError(503, "ANTI_SPOOFING_ERROR", "The liveness check could not run. Please try again.") from None
        main = max(faces, key=_area)
        score = float(main.get("antispoof_score", 0.0))
        if not main.get("is_real", False):
            raise AppError(422, "SPOOF_SUSPECTED", SPOOF_MSG)
        return score


def _to_detected(result: dict, confidence: float, with_embedding: bool) -> DetectedFace:
    """Adapter from DeepFace's result dict (facial_area x/y/w/h) to DetectedFace."""
    box = result.get("facial_area") or {}
    embedding = [float(v) for v in result["embedding"]] if with_embedding and "embedding" in result else None
    return DetectedFace(
        x=int(box.get("x", 0)),
        y=int(box.get("y", 0)),
        w=int(box.get("w", 0)),
        h=int(box.get("h", 0)),
        confidence=float(confidence or 0.0),
        embedding=embedding,
    )


def iou(a: DetectedFace, b: DetectedFace) -> float:
    ax2, ay2, bx2, by2 = a.x + a.w, a.y + a.h, b.x + b.w, b.y + b.h
    iw = max(0, min(ax2, bx2) - max(a.x, b.x))
    ih = max(0, min(ay2, by2) - max(a.y, b.y))
    inter = iw * ih
    union = a.w * a.h + b.w * b.h - inter
    return inter / union if union > 0 else 0.0


def _match_liveness(face: DetectedFace, checks: list[tuple[DetectedFace, bool]]) -> bool:
    """Liveness of the anti-spoofing detection overlapping this face; no overlap = not verified."""
    best = max(checks, key=lambda c: iou(face, c[0]), default=None)
    return bool(best and iou(face, best[0]) >= 0.5 and best[1])


def _area(result: dict) -> int:
    box = result.get("facial_area") or {}
    return int(box.get("w", 0)) * int(box.get("h", 0))


def select_single_face(results: list[dict], min_secondary_ratio: float) -> list[float]:
    """Return the embedding of the one person in the frame.

    Detections much smaller than the main face (tiny background faces or detector false
    positives) are ignored. A second face of comparable size means two people are in the
    frame, which is rejected rather than guessing who is being verified."""
    if not results:
        raise AppError(422, "NO_FACE", NO_FACE_MSG)
    ranked = sorted(results, key=_area, reverse=True)
    primary_area = _area(ranked[0])
    significant = [r for r in ranked[1:] if primary_area and _area(r) >= min_secondary_ratio * primary_area]
    if significant:
        raise AppError(422, "MULTIPLE_FACES", MULTIPLE_FACES_MSG)
    return [float(x) for x in ranked[0]["embedding"]]


@lru_cache
def get_face_engine() -> FaceEngine:
    return DeepFaceEngine()


def start_warm_up() -> None:
    """Load the face models in a background thread at startup (does not block startup)."""
    if not deepface_installed():
        logger.warning("DeepFace is not installed; face registration and attendance will be unavailable.")
        return
    engine = get_face_engine()

    def run() -> None:
        try:
            engine.warm_up()  # type: ignore[attr-defined]
            logger.info("Face recognition models loaded.")
        except Exception:
            logger.exception("Face model warm-up failed; models will load on first use.")

    threading.Thread(target=run, name="face-warm-up", daemon=True).start()


def engine_status() -> str:
    if not deepface_installed():
        return "not_installed"
    if get_settings().face_anti_spoofing and not torch_installed():
        return "anti_spoofing_unavailable"
    engine = get_face_engine()
    return "ready" if getattr(engine, "ready", False) else "loading"


def distance(metric: str, a: list[float], b: list[float]) -> float:
    va = np.asarray(a, dtype=np.float64)
    vb = np.asarray(b, dtype=np.float64)
    if metric == "cosine":
        return float(1.0 - np.dot(va, vb) / (np.linalg.norm(va) * np.linalg.norm(vb)))
    if metric == "euclidean_l2":
        va = va / np.linalg.norm(va)
        vb = vb / np.linalg.norm(vb)
        return float(np.linalg.norm(va - vb))
    raise ValueError(f"Unsupported metric: {metric}")


def build_template(engine: FaceEngine, embedding: list[float]) -> dict[str, Any]:
    settings = get_settings()
    now = utcnow()
    return {
        "model": engine.model_name,
        "metric": settings.face_distance_metric,
        "detector": settings.face_detector,
        "embedding": embedding,
        "created_at": now,
        "updated_at": now,
    }


def compare_to_template(engine: FaceEngine, template: dict, probe: list[float]) -> dict[str, Any]:
    settings = get_settings()
    if template["model"] != engine.model_name or template["metric"] != settings.face_distance_metric:
        raise AppError(
            409,
            "TEMPLATE_MISMATCH",
            "This employee's face data was created with different settings. "
            "Register the employee's face again.",
        )
    d = distance(settings.face_distance_metric, template["embedding"], probe)
    return {
        "model": engine.model_name,
        "metric": settings.face_distance_metric,
        "distance": round(d, 4),
        "threshold": settings.face_threshold,
        "verified": d <= settings.face_threshold,
        "liveness_checked": settings.face_anti_spoofing,
    }
