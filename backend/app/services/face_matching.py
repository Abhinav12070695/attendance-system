"""Multi-face pipeline: quality filtering, 1:N identification and one-to-one assignment.

Pipeline for one captured frame (see services/group_attendance.py for the attendance part):

  1. The engine detects every face and computes all embeddings in one pass (analyze_faces).
  2. prepare_faces(): drops duplicate detections of the same face, orders faces left to right
     (Face 1, Face 2, ... are frame-local labels only), and flags faces that are not usable:
     low detector confidence, too small, cut off at the image edge, or invalid embedding.
  3. load_candidates(): every stored face template that was created with the configured model
     and metric. Templates from another model, or malformed ones, are skipped and reported;
     they never match.
  4. match_faces(): distances from every usable face to every candidate (vectorised), then a
     conservative decision per face and a frame-level one-to-one assignment:

     Per face (best = nearest employee, second = next-nearest DIFFERENT employee):
       - best distance > FACE_THRESHOLD                      -> unrecognized
       - second distance - best distance < AMBIGUITY_MARGIN  -> ambiguous (look-alikes)
       - otherwise                                           -> tentative match to best
     The nearest employee is never accepted just for being nearest.

     Frame level (one employee can appear at most once in a photo):
       - if several faces tentatively match the same employee, the closest face keeps the
         employee only if it is closer than every other claimant by at least the margin;
         the other claimants become ambiguous. If no face is clearly closer, ALL of them
         become ambiguous.
       - A losing face is never reassigned to its second-best employee: by construction that
         candidate failed the margin test, so an "optimal" one-to-one assignment (e.g. the
         Hungarian algorithm) would produce exactly the forced identities we must avoid.

     Ties and ordering are resolved by face index and employee id, so results are deterministic.

Calibrating FACE_THRESHOLD and FACE_AMBIGUITY_MARGIN: run scripts/calibrate_faces.py on photos
of your own employees (several per person). It reports same-person and different-person
distance ranges and suggests both values. Defaults were checked only on public sample photos.
"""

from dataclasses import dataclass, field
from typing import Any

import numpy as np
from pymongo.database import Database

from app.config import get_settings
from app.services.face import DetectedFace, iou

DUPLICATE_DETECTION_IOU = 0.6
EDGE_PIXELS = 2

ISSUE_MESSAGES = {
    "low_confidence": "The face is not clear enough. Face the camera in good light.",
    "too_small": "The face is too small in the photo. Move closer to the camera.",
    "at_edge": "The face is cut off at the edge of the photo. Move fully into the frame.",
    "invalid": "This face could not be processed. Take a new photo.",
}


@dataclass
class FaceObservation:
    face_index: int
    x: int
    y: int
    w: int
    h: int
    confidence: float
    embedding: list[float] | None
    is_real: bool | None = None
    issue: str | None = None  # key of ISSUE_MESSAGES when not usable

    @property
    def box(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "width": self.w, "height": self.h}


@dataclass
class Candidates:
    employee_ids: list[Any]
    matrix: np.ndarray  # one L2-normalised row per employee
    skipped_incompatible: int = 0
    skipped_invalid: int = 0


@dataclass
class Match:
    status: str  # "matched" | "unrecognized" | "ambiguous"
    employee_id: Any = None
    distance: float | None = None
    reason: str | None = None
    conflicts_with: list[int] = field(default_factory=list)


def _valid_embedding(values: list[float] | None, dim: int | None = None) -> bool:
    if not values:
        return False
    arr = np.asarray(values, dtype=np.float64)
    if arr.ndim != 1 or not np.all(np.isfinite(arr)) or np.linalg.norm(arr) == 0:
        return False
    return dim is None or arr.shape[0] == dim


def prepare_faces(raw: list[DetectedFace], width: int, height: int) -> list[FaceObservation]:
    """Deduplicate, order left to right, clip boxes to the image and flag unusable faces."""
    settings = get_settings()
    kept: list[DetectedFace] = []
    for face in sorted(raw, key=lambda f: f.confidence, reverse=True):
        if face.w <= 0 or face.h <= 0:
            continue
        if any(iou(face, other) > DUPLICATE_DETECTION_IOU for other in kept):
            continue  # the detector reported the same face twice
        kept.append(face)
    kept.sort(key=lambda f: (f.x + f.w / 2, f.y))

    observations: list[FaceObservation] = []
    for index, face in enumerate(kept, start=1):
        x0, y0 = max(face.x, 0), max(face.y, 0)
        x1, y1 = min(face.x + face.w, width), min(face.y + face.h, height)
        issue = None
        if face.confidence < settings.face_min_detection_confidence:
            issue = "low_confidence"
        elif min(face.w, face.h) < settings.face_min_size_px:
            issue = "too_small"
        elif (
            face.x < EDGE_PIXELS
            or face.y < EDGE_PIXELS
            or face.x + face.w > width - EDGE_PIXELS
            or face.y + face.h > height - EDGE_PIXELS
        ):
            issue = "at_edge"  # touching or crossing the border: part of the face may be missing
        elif face.embedding is not None and not _valid_embedding(face.embedding):
            issue = "invalid"
        observations.append(
            FaceObservation(
                face_index=index,
                x=x0,
                y=y0,
                w=max(x1 - x0, 0),
                h=max(y1 - y0, 0),
                confidence=face.confidence,
                embedding=face.embedding,
                is_real=face.is_real,
                issue=issue,
            )
        )
    return observations


def load_candidates(db: Database, model_name: str) -> Candidates:
    """Face templates usable with the configured model and metric, one per employee."""
    metric = get_settings().face_distance_metric
    ids: list[Any] = []
    rows: list[np.ndarray] = []
    incompatible = invalid = 0
    dim: int | None = None
    projection = {"employee_id": 1, "embedding": 1, "model": 1, "metric": 1}
    for template in db.face_templates.find({}, projection).sort("employee_id", 1):
        if template.get("model") != model_name or template.get("metric") != metric:
            incompatible += 1
            continue
        embedding = template.get("embedding")
        if not _valid_embedding(embedding, dim):
            invalid += 1
            continue
        vector = np.asarray(embedding, dtype=np.float64)
        dim = dim or vector.shape[0]
        ids.append(template["employee_id"])
        rows.append(vector / np.linalg.norm(vector))
    matrix = np.vstack(rows) if rows else np.zeros((0, dim or 1))
    return Candidates(ids, matrix, incompatible, invalid)


def distance_matrix(probes: np.ndarray, candidates: np.ndarray, metric: str) -> np.ndarray:
    """Distances between L2-normalised probe rows and candidate rows (faces x employees)."""
    if metric == "cosine":
        return 1.0 - probes @ candidates.T
    if metric == "euclidean_l2":
        sq = np.clip(2.0 - 2.0 * (probes @ candidates.T), 0.0, None)
        return np.sqrt(sq)
    raise ValueError(f"Unsupported metric: {metric}")


def match_faces(faces: list[FaceObservation], candidates: Candidates) -> dict[int, Match]:
    """Identify usable faces against the candidates. Keys are face indices."""
    settings = get_settings()
    threshold, margin = settings.face_threshold, settings.face_ambiguity_margin
    results: dict[int, Match] = {}
    usable = [f for f in faces if f.issue is None and f.embedding is not None]
    if not usable:
        return results
    if len(candidates.employee_ids) == 0:
        return {f.face_index: Match("unrecognized", reason="no_enrolled_faces") for f in usable}

    dim = candidates.matrix.shape[1]
    probes, probe_faces = [], []
    for face in usable:
        if not _valid_embedding(face.embedding, dim):
            results[face.face_index] = Match("unrecognized", reason="incompatible_embedding")
            continue
        vector = np.asarray(face.embedding, dtype=np.float64)
        probes.append(vector / np.linalg.norm(vector))
        probe_faces.append(face)
    if not probes:
        return results

    distances = distance_matrix(np.vstack(probes), candidates.matrix, settings.face_distance_metric)

    # Step 1: decision per face.
    tentative: dict[int, tuple[Any, float]] = {}
    for row, face in zip(distances, probe_faces):
        order = np.lexsort((np.array([str(e) for e in candidates.employee_ids]), row))
        best = order[0]
        d1 = float(row[best])
        d2 = float(row[order[1]]) if len(order) > 1 else float("inf")
        if d1 > threshold:
            results[face.face_index] = Match("unrecognized", distance=round(d1, 4), reason="no_match_within_threshold")
        elif d2 - d1 < margin:
            results[face.face_index] = Match("ambiguous", distance=round(d1, 4), reason="similar_employees")
        else:
            tentative[face.face_index] = (candidates.employee_ids[best], d1)

    # Step 2: one employee per photo.
    claims: dict[Any, list[tuple[float, int]]] = {}
    for face_index, (employee_id, d) in tentative.items():
        claims.setdefault(employee_id, []).append((d, face_index))
    for employee_id, claimants in claims.items():
        claimants.sort()
        if len(claimants) == 1:
            d, face_index = claimants[0]
            results[face_index] = Match("matched", employee_id=employee_id, distance=round(d, 4))
            continue
        indices = [i for _, i in claimants]
        (d_best, i_best), (d_next, _) = claimants[0], claimants[1]
        if d_next - d_best >= margin:
            results[i_best] = Match("matched", employee_id=employee_id, distance=round(d_best, 4))
            for d, face_index in claimants[1:]:
                results[face_index] = Match(
                    "ambiguous", distance=round(d, 4), reason="same_employee_as_another_face", conflicts_with=[i_best]
                )
        else:
            for d, face_index in claimants:
                results[face_index] = Match(
                    "ambiguous",
                    distance=round(d, 4),
                    reason="same_employee_as_another_face",
                    conflicts_with=[i for i in indices if i != face_index],
                )
    return results
