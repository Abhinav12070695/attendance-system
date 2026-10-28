import pytest

from app.errors import AppError
from app.services.face import compare_to_template, distance, select_single_face
from tests.conftest import FakeFaceEngine


def test_cosine_distance():
    assert distance("cosine", [1, 0], [1, 0]) == pytest.approx(0.0)
    assert distance("cosine", [1, 0], [0, 1]) == pytest.approx(1.0)
    assert distance("cosine", [1, 0], [-1, 0]) == pytest.approx(2.0)


def test_euclidean_l2_distance():
    assert distance("euclidean_l2", [3, 0], [5, 0]) == pytest.approx(0.0)
    assert distance("euclidean_l2", [1, 0], [0, 1]) == pytest.approx(2 ** 0.5)


def test_threshold_applied():
    engine = FakeFaceEngine()
    template = {"model": "Facenet512", "metric": "cosine", "embedding": [1.0, 0.0, 0.0, 0.0]}
    assert compare_to_template(engine, template, [1.0, 0.05, 0.0, 0.0])["verified"] is True
    assert compare_to_template(engine, template, [0.0, 1.0, 0.0, 0.0])["verified"] is False


def test_template_from_other_model_rejected():
    engine = FakeFaceEngine()
    template = {"model": "ArcFace", "metric": "cosine", "embedding": [1.0, 0.0]}
    with pytest.raises(AppError) as info:
        compare_to_template(engine, template, [1.0, 0.0])
    assert info.value.code == "TEMPLATE_MISMATCH"


def _det(w: int, h: int, value: float) -> dict:
    return {"facial_area": {"x": 0, "y": 0, "w": w, "h": h}, "embedding": [value, 1.0]}


def test_select_single_face_ignores_tiny_detections():
    # Mirrors a real detector false positive: a 50x50 box next to a 320x320 face.
    embedding = select_single_face([_det(50, 50, 9.0), _det(320, 320, 1.0)], 0.2)
    assert embedding == [1.0, 1.0]


def test_select_single_face_rejects_two_people():
    with pytest.raises(AppError) as info:
        select_single_face([_det(340, 340, 1.0), _det(300, 300, 2.0)], 0.2)
    assert info.value.code == "MULTIPLE_FACES"


def test_select_single_face_requires_a_face():
    with pytest.raises(AppError) as info:
        select_single_face([], 0.2)
    assert info.value.code == "NO_FACE"
