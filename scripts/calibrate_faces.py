"""Check FACE_THRESHOLD and FACE_AMBIGUITY_MARGIN on photos of your own people.

Usage (from the project root, with the backend virtual environment active):
    python scripts/calibrate_faces.py C:\\path\\to\\samples

The samples folder has one sub-folder per person (several photos each, taken like real punch
photos: the same camera, light and distance). Photos are only read; nothing is stored or sent
anywhere, and no database is used. The script prints:

  - same-person distances (should be BELOW the threshold),
  - different-person distances (should be ABOVE the threshold),
  - the closest pair of different people (what the ambiguity margin protects against),
  - suggested values, and how many photos the current settings would get wrong.

Treat the suggestion as a starting point: more people and more photos give a better estimate.
Use photos only with the consent of the people in them.
"""

import itertools
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND))

from app.config import get_settings  # noqa: E402
from app.errors import AppError  # noqa: E402
from app.services.face import DeepFaceEngine, distance  # noqa: E402
from app.services.images import decode_image, to_array  # noqa: E402

IMAGE_TYPES = {".jpg", ".jpeg", ".png"}


def stats(values: list[float]) -> str:
    if not values:
        return "n/a"
    values = sorted(values)
    p = lambda q: values[min(int(q * len(values)), len(values) - 1)]  # noqa: E731
    return f"min {values[0]:.3f}  median {p(0.5):.3f}  95% {p(0.95):.3f}  max {values[-1]:.3f}  (n={len(values)})"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    root = Path(sys.argv[1])
    settings = get_settings()
    metric = settings.face_distance_metric
    engine = DeepFaceEngine()
    print(f"Model {engine.model_name}, detector {engine.detector}, metric {metric}")
    print(f"Current FACE_THRESHOLD={settings.face_threshold}  FACE_AMBIGUITY_MARGIN={settings.face_ambiguity_margin}\n")

    embeddings: dict[str, list[tuple[str, list[float]]]] = {}
    for folder in sorted(p for p in root.iterdir() if p.is_dir()):
        for photo in sorted(p for p in folder.iterdir() if p.suffix.lower() in IMAGE_TYPES):
            try:
                vector = engine.represent(to_array(decode_image(photo.read_bytes())))
            except AppError as err:
                print(f"  skipped {folder.name}/{photo.name}: {err.message}")
                continue
            embeddings.setdefault(folder.name, []).append((photo.name, vector))
    people = {name: items for name, items in embeddings.items() if items}
    if len(people) < 2:
        print("Need photos of at least two people.")
        return 1

    genuine: list[float] = []
    for items in people.values():
        genuine += [distance(metric, a[1], b[1]) for a, b in itertools.combinations(items, 2)]
    impostor: list[tuple[float, str]] = []
    nearest_other: dict[str, float] = {}
    for (name_a, items_a), (name_b, items_b) in itertools.combinations(people.items(), 2):
        for a, b in itertools.product(items_a, items_b):
            d = distance(metric, a[1], b[1])
            impostor.append((d, f"{name_a}/{a[0]} vs {name_b}/{b[0]}"))
            nearest_other[name_a] = min(nearest_other.get(name_a, d), d)
            nearest_other[name_b] = min(nearest_other.get(name_b, d), d)
    impostor_values = [d for d, _ in impostor]

    print(f"Same person:      {stats(genuine)}")
    print(f"Different people: {stats(impostor_values)}")
    closest = min(impostor)
    print(f"Closest different people: {closest[0]:.3f}  ({closest[1]})\n")

    if genuine:
        highest_genuine = max(genuine)
        lowest_impostor = min(impostor_values)
        if highest_genuine < lowest_impostor:
            midpoint = round((highest_genuine + lowest_impostor) / 2, 3)
            print(f"Same-person and different-people ranges do not overlap (midpoint {midpoint}).")
            if highest_genuine <= settings.face_threshold:
                print("The current threshold already accepts every same-person pair: keep it. A higher (looser)")
                print("value would accept more look-alikes in a larger workforce than these photos show.")
            else:
                print(f"Some same-person pairs are above the current threshold. Consider FACE_THRESHOLD ~ "
                      f"{round(min(highest_genuine + 0.02, midpoint), 3)} (still below the closest different people), or retake")
                print("the registration photos in the lighting and distance used at the station.")
        else:
            print("WARNING: the ranges overlap; no threshold separates everyone in these photos.")
            print("Use better photos (front-facing, good light) or a stricter (lower) threshold.")
        # Margin: between a person's typical own distance and the nearest other person.
        gaps = []
        for name, items in people.items():
            own = [distance(metric, a[1], b[1]) for a, b in itertools.combinations(items, 2)]
            if own and name in nearest_other:
                gaps.append(nearest_other[name] - max(own))
        if gaps:
            print(f"Smallest gap between a person's own photos and the nearest other person: {min(gaps):.3f}")
            print("FACE_AMBIGUITY_MARGIN should be clearly smaller than this gap (default 0.05).")

    false_rejects = sum(d > settings.face_threshold for d in genuine)
    false_accepts = sum(d <= settings.face_threshold for d in impostor_values)
    print(f"\nWith the current threshold: {false_rejects} same-person pair(s) would be rejected, "
          f"{false_accepts} different-person pair(s) would be accepted.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
