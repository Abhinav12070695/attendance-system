"""Unit tests for the multi-face pipeline (services/face_matching.py) and the DeepFace adapter.

These use hand-made embeddings with known distances, so the matching policy is tested
independently of any face model."""

import math
from types import SimpleNamespace

import numpy as np
import pytest

from app.config import get_settings
from app.errors import AppError
from app.services import face as face_module
from app.services.face import DeepFaceEngine, DetectedFace
from app.services.face_matching import Candidates, distance_matrix, load_candidates, match_faces, prepare_faces


def unit(angle_deg: float) -> list[float]:
    """2-D unit vector; cosine distance between unit(a) and unit(b) is 1 - cos(a - b)."""
    r = math.radians(angle_deg)
    return [math.cos(r), math.sin(r)]


def angle_for(distance: float) -> float:
    return math.degrees(math.acos(1 - distance))


def face(x, embedding=None, y=50, w=100, h=100, confidence=0.99, is_real=None) -> DetectedFace:
    return DetectedFace(x=x, y=y, w=w, h=h, confidence=confidence, embedding=embedding, is_real=is_real)


def candidates(*angles: float, ids=None) -> Candidates:
    ids = ids or [f"emp{i}" for i in range(len(angles))]
    return Candidates(list(ids), np.array([unit(a) for a in angles]))


def observe(*faces: DetectedFace, width=1000, height=400):
    return prepare_faces(list(faces), width, height)


# ---------------------------------------------------------------- prepare_faces


def test_faces_numbered_left_to_right_regardless_of_detector_order():
    faces = observe(face(600, unit(0)), face(100, unit(90)), face(350, unit(180)))
    assert [(f.face_index, f.x) for f in faces] == [(1, 100), (2, 350), (3, 600)]


def test_duplicate_detections_of_one_face_are_merged():
    faces = observe(face(100, unit(0), confidence=0.95), face(105, unit(1), confidence=0.99), face(500, unit(90)))
    assert len(faces) == 2 and faces[0].confidence == 0.99


@pytest.mark.parametrize(
    "detected, issue",
    [
        (face(100, unit(0), confidence=0.5), "low_confidence"),
        (face(100, unit(0), w=30, h=30), "too_small"),
        (face(0, unit(0)), "at_edge"),
        (face(950, unit(0)), "at_edge"),  # extends past the right border (950 + 100 > 1000)
        (face(100, unit(0), y=-10), "at_edge"),
        (face(100, [float("nan"), 1.0]), "invalid"),
        (face(100, [0.0, 0.0]), "invalid"),
        (face(100, unit(0)), None),
    ],
)
def test_quality_issues(detected, issue):
    (observation,) = observe(detected)
    assert observation.issue == issue
    assert observation.x >= 0 and observation.x + observation.w <= 1000  # clipped to the image


def test_zero_size_detections_are_dropped():
    assert observe(face(100, unit(0), w=0)) == []


# ---------------------------------------------------------------- match_faces


def test_confident_match():
    faces = observe(face(100, unit(5)))
    result = match_faces(faces, candidates(0, 120))[1]
    assert result.status == "matched" and result.employee_id == "emp0"


def test_nearest_employee_not_accepted_outside_threshold():
    threshold = get_settings().face_threshold
    faces = observe(face(100, unit(angle_for(threshold + 0.01))))
    result = match_faces(faces, candidates(0, 179))[1]
    assert result.status == "unrecognized" and result.employee_id is None


def test_just_inside_threshold_matches():
    threshold = get_settings().face_threshold
    faces = observe(face(100, unit(angle_for(threshold - 0.01))))
    assert match_faces(faces, candidates(0, 179))[1].status == "matched"


def test_two_close_employees_are_ambiguous():
    # Probe between two employees: both within threshold, difference below the margin.
    faces = observe(face(100, unit(10)))
    result = match_faces(faces, candidates(0, 20))[1]
    assert result.status == "ambiguous" and result.reason == "similar_employees" and result.employee_id is None


def test_margin_respected():
    margin = get_settings().face_ambiguity_margin
    # emp0 at distance 0.02, emp1 at 0.02 + margin + 0.01 -> clear; at 0.02 + margin - 0.01 -> ambiguous
    d1 = 0.02
    probe = 0.0
    a0 = angle_for(d1)
    clear = candidates(probe + a0, probe - angle_for(d1 + margin + 0.01))
    unclear = candidates(probe + a0, probe - angle_for(d1 + margin - 0.01))
    faces = observe(face(100, unit(probe)))
    assert match_faces(faces, clear)[1].status == "matched"
    assert match_faces(faces, unclear)[1].status == "ambiguous"


def test_same_employee_claimed_by_two_faces_equally_is_ambiguous_for_both():
    faces = observe(face(100, unit(1)), face(500, unit(-1)))
    results = match_faces(faces, candidates(0, 150))
    assert results[1].status == results[2].status == "ambiguous"
    assert results[1].conflicts_with == [2] and results[2].conflicts_with == [1]


def test_clear_winner_keeps_employee_loser_not_reassigned():
    # Face 2 is closer to emp0; face 1 is also within threshold of emp0 and its second-best
    # (emp1) is outside the threshold. The loser becomes ambiguous, never emp1.
    faces = observe(face(100, unit(angle_for(0.15))), face(500, unit(0)))
    results = match_faces(faces, candidates(0, 150))
    assert results[2].status == "matched" and results[2].employee_id == "emp0"
    assert results[1].status == "ambiguous" and results[1].employee_id is None


def test_each_employee_assigned_at_most_once_in_frame():
    faces = observe(*(face(50 + 120 * i, unit(a)) for i, a in enumerate([0, 1, 120, 121, 240])))
    results = match_faces(faces, candidates(0, 120, 240))
    matched = [r.employee_id for r in results.values() if r.status == "matched"]
    assert len(matched) == len(set(matched)) == 1  # only emp2 (one clear face)
    assert results[5].employee_id == "emp2"


def test_no_enrolled_faces():
    faces = observe(face(100, unit(0)))
    empty = Candidates([], np.zeros((0, 2)))
    assert match_faces(faces, empty)[1].reason == "no_enrolled_faces"


def test_incompatible_probe_dimension_never_matches():
    faces = observe(face(100, [1.0, 0.0, 0.0]))
    assert match_faces(faces, candidates(0))[1].reason == "incompatible_embedding"


def test_poor_quality_faces_are_not_matched():
    faces = observe(face(100, unit(0), confidence=0.1))
    assert match_faces(faces, candidates(0)) == {}


def test_results_independent_of_detector_and_candidate_order():
    detected = [face(100, unit(2)), face(400, unit(118)), face(700, unit(300))]
    forward = match_faces(observe(*detected), candidates(0, 120, 240))
    backward = match_faces(observe(*reversed(detected)), candidates(240, 120, 0, ids=["emp2", "emp1", "emp0"]))
    assert {k: (v.status, v.employee_id) for k, v in forward.items()} == {
        k: (v.status, v.employee_id) for k, v in backward.items()
    }


def test_euclidean_l2_distance_matrix():
    probes = np.array([unit(0)])
    cands = np.array([unit(0), unit(90)])
    assert distance_matrix(probes, cands, "euclidean_l2") == pytest.approx(np.array([[0.0, math.sqrt(2)]]))
    with pytest.raises(ValueError):
        distance_matrix(probes, cands, "manhattan")


def test_load_candidates_skips_unusable_templates():
    rows = [
        {"employee_id": 1, "model": "Facenet512", "metric": "cosine", "embedding": [3.0, 4.0]},
        {"employee_id": 2, "model": "ArcFace", "metric": "cosine", "embedding": [1.0, 0.0]},
        {"employee_id": 3, "model": "Facenet512", "metric": "cosine", "embedding": [1.0, 0.0, 0.0]},
        {"employee_id": 4, "model": "Facenet512", "metric": "cosine", "embedding": None},
        {"employee_id": 5, "model": "Facenet512", "metric": "cosine", "embedding": [0.0, 2.0]},
    ]

    class Cursor(list):
        def sort(self, *_args):
            return self

    db = SimpleNamespace(face_templates=SimpleNamespace(find=lambda *_a: Cursor(rows)))
    result = load_candidates(db, "Facenet512")
    assert result.employee_ids == [1, 5]
    assert result.skipped_incompatible == 1 and result.skipped_invalid == 2
    assert np.allclose(np.linalg.norm(result.matrix, axis=1), 1.0)


# ---------------------------------------------------------------- DeepFace adapter (model mocked)


class FakeDeepFace:
    def __init__(self, represent_result=None, represent_error=None, extract_result=None):
        self.represent_result, self.represent_error = represent_result, represent_error
        self.extract_result = extract_result or []
        self.calls = []

    def represent(self, **kwargs):
        self.calls.append(("represent", kwargs))
        if self.represent_error:
            raise self.represent_error
        return self.represent_result

    def extract_faces(self, **kwargs):
        self.calls.append(("extract_faces", kwargs))
        return self.extract_result


def engine_with(fake: FakeDeepFace) -> DeepFaceEngine:
    engine = DeepFaceEngine()
    engine._module = lambda: fake  # type: ignore[method-assign]
    return engine


RGB = np.zeros((200, 300, 3), dtype=np.uint8)


def test_analyze_faces_maps_results_and_bounds_work():
    fake = FakeDeepFace(represent_result=[
        {"embedding": [0.1, 0.2], "facial_area": {"x": 10, "y": 20, "w": 50, "h": 60}, "face_confidence": 0.98},
        {"embedding": [0.3, 0.4], "facial_area": {"x": 100, "y": 20, "w": 55, "h": 60}, "face_confidence": 0.97},
    ])
    faces = engine_with(fake).analyze_faces(RGB)
    assert [(f.x, f.w, f.confidence, f.embedding) for f in faces] == [(10, 50, 0.98, [0.1, 0.2]), (100, 55, 0.97, [0.3, 0.4])]
    kwargs = fake.calls[0][1]
    assert kwargs["max_faces"] == get_settings().face_max_per_frame + 1
    assert kwargs["enforce_detection"] is True


def test_analyze_faces_no_face_returns_empty():
    fake = FakeDeepFace(represent_error=ValueError("Face could not be detected in numpy array."))
    assert engine_with(fake).analyze_faces(RGB) == []


def test_analyze_faces_engine_failure_is_503():
    fake = FakeDeepFace(represent_error=RuntimeError("model crashed"))
    with pytest.raises(AppError) as info:
        engine_with(fake).analyze_faces(RGB)
    assert info.value.status_code == 503 and info.value.code == "FACE_ENGINE_ERROR"


def test_detect_faces_ignores_whole_image_fallback():
    fake = FakeDeepFace(extract_result=[
        {"facial_area": {"x": 0, "y": 0, "w": 300, "h": 200}, "confidence": 0},
    ])
    assert engine_with(fake).detect_faces(RGB) == []


def test_liveness_assigned_per_face_by_overlap(monkeypatch):
    monkeypatch.setattr(get_settings(), "face_anti_spoofing", True)
    monkeypatch.setattr(face_module, "torch_installed", lambda: True)
    fake = FakeDeepFace(
        represent_result=[
            {"embedding": [0.1, 0.2], "facial_area": {"x": 10, "y": 20, "w": 50, "h": 60}, "face_confidence": 0.98},
            {"embedding": [0.3, 0.4], "facial_area": {"x": 150, "y": 20, "w": 50, "h": 60}, "face_confidence": 0.98},
            {"embedding": [0.5, 0.6], "facial_area": {"x": 230, "y": 20, "w": 50, "h": 60}, "face_confidence": 0.98},
        ],
        extract_result=[
            {"facial_area": {"x": 12, "y": 20, "w": 50, "h": 60}, "confidence": 0.99, "is_real": True},
            {"facial_area": {"x": 150, "y": 22, "w": 50, "h": 60}, "confidence": 0.99, "is_real": False},
        ],
    )
    faces = engine_with(fake).analyze_faces(RGB)
    # Third face had no overlapping liveness result: treated as not verified live.
    assert [f.is_real for f in faces] == [True, False, False]
