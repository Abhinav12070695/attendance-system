"""Integration tests against a REAL MongoDB server.

Run (PowerShell):
    $env:MONGO_TEST_URI = "mongodb://localhost:27017"
    python -m pytest tests_integration -v

Each run uses a new, uniquely named database (attendance_it_<random>) and drops only
that database afterwards. Your real attendance database is never touched.

Without MONGO_TEST_URI every test is skipped. MONGO_TEST_URI=mongomock:// runs the suite
against the in-memory stand-in, which only checks the test code itself, not MongoDB.
"""

import os
import tempfile
import uuid

import pytest

TEST_URI = os.environ.get("MONGO_TEST_URI", "")
DB_NAME = f"attendance_it_{uuid.uuid4().hex[:10]}"

os.environ["MONGO_DB_NAME"] = DB_NAME
os.environ.setdefault("JWT_SECRET", "integration-secret-" + "x" * 40)
os.environ.setdefault("AADHAAR_PEPPER", "integration-pepper-12")
os.environ.setdefault("LOGIN_ATTEMPTS_PER_MINUTE", "1000")
os.environ.setdefault("FACE_WARMUP", "false")
os.environ.setdefault("UPLOAD_DIR", tempfile.mkdtemp(prefix="att-it-uploads-"))
if TEST_URI and not TEST_URI.startswith("mongomock"):
    os.environ["MONGO_URI"] = TEST_URI


def make_client():
    if TEST_URI.startswith("mongomock"):
        import mongomock

        return mongomock.MongoClient(tz_aware=True)
    from pymongo import MongoClient

    return MongoClient(TEST_URI, serverSelectionTimeoutMS=5000, tz_aware=True)


@pytest.fixture(scope="session")
def mongo_client():
    if not TEST_URI:
        pytest.skip("MONGO_TEST_URI not set")
    client = make_client()
    client.admin.command("ping")
    yield client
    client.drop_database(DB_NAME)  # only the throwaway test database
    client.close()


@pytest.fixture
def db(mongo_client):
    import app.db as app_db

    app_db._client = mongo_client
    app_db._indexes_ready = False
    database = mongo_client[DB_NAME]
    for name in database.list_collection_names():
        database.drop_collection(name)
    yield database
