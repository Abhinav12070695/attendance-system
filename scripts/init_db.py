"""Create MongoDB indexes and the uploads folder. Safe to run any number of times.

Usage (from the project root, with the backend virtual environment active):
    python scripts/init_db.py
"""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND))

from pymongo.errors import OperationFailure, PyMongoError  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import get_db, init_indexes  # noqa: E402


def main() -> int:
    settings = get_settings()
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    try:
        db = get_db()
        db.command("ping")
        init_indexes(db)
    except OperationFailure as exc:
        print(f"Connected, but an index could not be created: {exc.details.get('errmsg') if exc.details else exc}")
        print("This usually means duplicate values (for example two employees with the same ID) already exist.")
        return 1
    except PyMongoError as exc:
        print(f"Could not reach MongoDB: {type(exc).__name__}. Check MONGO_URI in backend/.env.")
        return 1

    admin_exists = db.users.find_one({"role": "admin"}, {"_id": 1}) is not None
    print(f"Database '{settings.mongo_db_name}' is ready. Indexes created or already present.")
    print(f"Uploads folder: {settings.upload_dir}")
    if admin_exists:
        print("An administrator exists. Sign in from the web app.")
    else:
        print("No administrator yet. Open the web app to complete first-run setup.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
