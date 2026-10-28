"""Multi-face pipeline with the REAL face engine (DeepFace), on photos you provide.

No photos are shipped with the project. To run, put photos of a few consenting people (or a
public face dataset) in a folder, one sub-folder per person with at least two photos each,
plus an optional "_unknown" sub-folder with photos of people who are NOT enrolled:

    samples/
      person1/ a.jpg b.jpg
      person2/ a.jpg b.jpg
      person3/ a.jpg b.jpg
      _unknown/ x.jpg

Then (PowerShell, from backend/ with the virtual environment active):

    $env:FACE_SAMPLES_DIR = "C:\\path\\to\\samples"
    python -m pytest tests_integration/test_real_face_pipeline.py -v

The first photo of each person is enrolled; group photos are composed from the others (each
face cropped with margin and placed side by side) and processed exactly as the punch station
does. An in-memory database is used; nothing is written to your MongoDB.
"""

import io
import os
from pathlib import Path

import pytest

SAMPLES = os.environ.get("FACE_SAMPLES_DIR", "")
pytestmark = pytest.mark.skipif(not SAMPLES, reason="Set FACE_SAMPLES_DIR to run real face tests")

IMAGE_TYPES = {".jpg", ".jpeg", ".png"}


def _photos(folder: Path) -> list[Path]:
    return sorted(p for p in folder.iterdir() if p.suffix.lower() in IMAGE_TYPES)


@pytest.fixture(scope="module")
def engine():
    pytest.importorskip("deepface")
    from app.services.face import DeepFaceEngine

    return DeepFaceEngine()


@pytest.fixture(scope="module")
def people():
    root = Path(SAMPLES)
    found = {d.name: _photos(d) for d in sorted(root.iterdir()) if d.is_dir() and not d.name.startswith("_")}
    found = {name: photos for name, photos in found.items() if len(photos) >= 2}
    if len(found) < 2:
        pytest.skip("FACE_SAMPLES_DIR needs at least two people with two photos each")
    unknown = _photos(root / "_unknown") if (root / "_unknown").is_dir() else []
    return found, unknown


@pytest.fixture
def db():
    import mongomock

    from app.db import init_indexes

    database = mongomock.MongoClient(tz_aware=True)["real_face_pipeline"]
    init_indexes(database)
    return database


def _rgb(path: Path):
    from app.services.images import decode_image, to_array

    return to_array(decode_image(path.read_bytes()))


def _face_tile(engine, path: Path, height: int = 360):
    """The main face of a photo, cropped with generous margin, resized to a fixed height."""
    from PIL import Image

    rgb = _rgb(path)
    faces = engine.detect_faces(rgb)
    assert faces, f"no face found in {path.name}"
    f = max(faces, key=lambda d: d.w * d.h)
    pad_x, pad_y = int(f.w * 0.6), int(f.h * 0.6)
    box = (max(f.x - pad_x, 0), max(f.y - pad_y, 0), min(f.x + f.w + pad_x, rgb.shape[1]), min(f.y + f.h + pad_y, rgb.shape[0]))
    tile = Image.fromarray(rgb).crop(box)
    return tile.resize((max(int(tile.width * height / tile.height), 1), height))


def _group_photo(tiles, gap: int = 40):
    """Compose tiles side by side on a grey background, as one JPEG -> decoded like an upload."""
    from PIL import Image

    from app.services.images import decode_image, to_array

    width = gap + sum(t.width + gap for t in tiles)
    height = max(t.height for t in tiles) + 2 * gap
    canvas = Image.new("RGB", (width, height), (120, 120, 120))
    x = gap
    for tile in tiles:
        canvas.paste(tile, (x, gap))
        x += tile.width + gap
    buffer = io.BytesIO()
    canvas.save(buffer, format="JPEG", quality=92)
    return to_array(decode_image(buffer.getvalue()))


def _enrol(db, engine, people) -> dict[str, object]:
    from bson import ObjectId

    from app.services.face import build_template
    from app.utils_time import utcnow

    ids = {}
    for i, (name, photos) in enumerate(people.items(), 1):
        oid = ObjectId()
        db.employees.insert_one({
            "_id": oid, "emp_code": f"RF-{i:03d}", "name": f"Sample {name}", "status": "active",
            "has_face": True, "created_at": utcnow(), "updated_at": utcnow(),
        })
        db.face_templates.insert_one({"employee_id": oid, **build_template(engine, engine.represent(_rgb(photos[0])))})
        ids[name] = str(oid)
    return ids


def test_group_of_enrolled_people_and_an_unknown_person(db, engine, people):
    from app.services.group_attendance import process_capture

    known, unknown = people
    ids = _enrol(db, engine, known)
    names = list(known)[:3]
    tiles = [_face_tile(engine, known[n][1]) for n in names]
    expected = [ids[n] for n in names]
    if unknown:
        tiles.insert(1, _face_tile(engine, unknown[0]))
        expected.insert(1, None)

    result = process_capture(db, engine, _group_photo(tiles), "punch_in", "multi")
    assert result["faces_detected"] == len(tiles), result
    got = [r["employee_id"] if r["status"] == "verified_and_recorded" else None for r in result["results"]]
    assert got == expected, [(r["status"], r["employee_name"]) for r in result["results"]]
    if unknown:
        assert result["results"][1]["status"] == "unrecognized"
        assert result["status"] == "partial"
    assert db.attendance.count_documents({}) == len(names)

    # Same people again (reversed layout): nobody is punched twice.
    again = process_capture(db, engine, _group_photo(list(reversed(tiles))), "punch_in", "multi")
    statuses = [r["status"] for r in again["results"]]
    assert "verified_and_recorded" not in statuses
    assert statuses.count("already_checked_in") == len(names)
    assert db.attendance.count_documents({}) == len(names)


def test_single_mode_rejects_a_real_group_photo(db, engine, people):
    from app.errors import AppError
    from app.services.group_attendance import process_capture

    known, _unknown = people
    _enrol(db, engine, known)
    tiles = [_face_tile(engine, photos[1]) for photos in list(known.values())[:2]]
    with pytest.raises(AppError) as info:
        process_capture(db, engine, _group_photo(tiles), "punch_in", "single")
    assert info.value.code == "MULTIPLE_FACES"
    assert db.attendance.count_documents({}) == 0


def test_preview_boxes_match_the_faces(engine, people):
    from app.services.group_attendance import detect_preview

    known, _unknown = people
    tiles = [_face_tile(engine, photos[1]) for photos in list(known.values())[:3]]
    preview = detect_preview(engine, _group_photo(tiles))
    assert preview["faces_detected"] == len(tiles)
    xs = [f["bounding_box"]["x"] for f in preview["faces"]]
    assert xs == sorted(xs)
