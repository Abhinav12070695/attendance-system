"""Attendance from a camera capture: one person, or a group in one photo.

Each identified employee is processed on their own: their current state is re-read from
MongoDB and the punch is written with the same atomic, constraint-guarded operation as a
single punch (services/attendance.commit_punch). One face's outcome never changes another's:
an unrecognised face, an employee already checked in, or a database error for one employee
does not stop or roll back the others. Nothing is written for faces that are unrecognised,
ambiguous, of poor quality, inactive, or failed the liveness check.

A request-level error (no usable face at all, too many faces, unreadable photo, face engine
unavailable, database unreachable while loading face data) stops before any write.
"""

import logging
import uuid
from typing import Any

import numpy as np
from pymongo.database import Database
from pymongo.errors import PyMongoError

from app.config import get_settings
from app.errors import AppError
from app.services.attendance import check_transition, commit_punch
from app.services.face import MULTIPLE_FACES_MSG, NO_FACE_MSG, FaceEngine
from app.services.face_matching import ISSUE_MESSAGES, FaceObservation, load_candidates, match_faces, prepare_faces
from app.services.policy import close_stale_sessions, get_policy
from app.utils_time import utcnow

logger = logging.getLogger(__name__)

# How an attendance-rule refusal maps to a per-face status.
STATE_STATUS = {
    "ALREADY_PUNCHED_IN": "already_checked_in",
    "PREVIOUS_SESSION_OPEN": "already_checked_in",
    "ALREADY_COMPLETED_TODAY": "already_completed",
    "DAY_INCOMPLETE": "already_completed",
    "NOT_PUNCHED_IN": "not_checked_in",
    "CONCURRENT_UPDATE": "not_checked_in",
    "EMPLOYEE_INACTIVE": "inactive_employee",
}
SUMMARY_KEYS = {
    "verified_and_recorded": "recorded",
    "already_checked_in": "already_done",
    "already_completed": "already_done",
    "not_checked_in": "not_checked_in",
    "unrecognized": "unrecognized",
    "ambiguous": "ambiguous",
    "poor_face_quality": "poor_quality",
    "inactive_employee": "inactive",
    "verification_failed": "failed",
    "processing_failed": "failed",
}


def detect_preview(engine: FaceEngine, rgb: np.ndarray) -> dict[str, Any]:
    """Boxes for the preview overlay. No identification, nothing stored."""
    height, width = rgb.shape[:2]
    faces = prepare_faces(engine.detect_faces(rgb), width, height)
    return {
        "image_width": width,
        "image_height": height,
        "faces_detected": len(faces),
        "usable_faces": sum(1 for f in faces if f.issue is None),
        "max_faces": get_settings().face_max_per_frame,
        "faces": [
            {
                "face_index": f.face_index,
                "bounding_box": f.box,
                "usable": f.issue is None,
                "issue": f.issue,
                "message": ISSUE_MESSAGES[f.issue] if f.issue else "Face found.",
            }
            for f in faces
        ],
    }


def _result(face: FaceObservation, status: str, message: str, action: str, **extra: Any) -> dict[str, Any]:
    return {
        "face_index": face.face_index,
        "bounding_box": face.box,
        "status": status,
        "employee_id": None,
        "emp_code": None,
        "employee_name": None,
        "attendance_action": action,
        "attendance_status": None,
        "attendance_id": None,
        "recorded_at": None,
        "message": message,
        **extra,
    }


def _identity(employee: dict) -> dict[str, Any]:
    return {"employee_id": str(employee["_id"]), "emp_code": employee["emp_code"], "employee_name": employee["name"]}


def process_capture(db: Database, engine: FaceEngine, rgb: np.ndarray, action: str, mode: str) -> dict[str, Any]:
    settings = get_settings()
    height, width = rgb.shape[:2]
    faces = prepare_faces(engine.analyze_faces(rgb), width, height)
    usable = [f for f in faces if f.issue is None]

    if not faces:
        raise AppError(422, "NO_FACE", NO_FACE_MSG)
    if len(faces) > settings.face_max_per_frame:
        raise AppError(
            422,
            "TOO_MANY_FACES",
            f"More than {settings.face_max_per_frame} faces are in the photo; at most {settings.face_max_per_frame} "
            "can be processed at once. Split the group and take separate photos.",
        )
    if mode == "single":
        if len(usable) > 1:
            raise AppError(422, "MULTIPLE_FACES", MULTIPLE_FACES_MSG)
        if not usable:
            raise AppError(422, "POOR_FACE_QUALITY", ISSUE_MESSAGES[faces[0].issue or "invalid"])

    now = utcnow()
    policy = get_policy(db)
    close_stale_sessions(db, policy, now)
    candidates = load_candidates(db, engine.model_name)  # a database failure here aborts before any write
    matches = match_faces(faces, candidates)

    employees: dict[Any, dict] = {}
    matched_ids = [m.employee_id for m in matches.values() if m.status == "matched"]
    if matched_ids:
        employees = {e["_id"]: e for e in db.employees.find({"_id": {"$in": matched_ids}})}

    results: list[dict[str, Any]] = []
    for face in faces:
        if face.issue is not None:
            results.append(_result(face, "poor_face_quality", ISSUE_MESSAGES[face.issue], action))
            continue
        if face.is_real is False:
            results.append(
                _result(face, "verification_failed", "This looks like a photo or a screen, not a live person. Nothing recorded.", action)
            )
            continue
        match = matches.get(face.face_index)
        if match is None or match.status == "unrecognized":
            results.append(_result(face, "unrecognized", "Not recognised as a registered employee. No attendance recorded.", action))
            continue
        if match.status == "ambiguous":
            message = (
                f"Matches the same employee as Face {', '.join(map(str, match.conflicts_with))}. No attendance recorded; retake with each person clearly visible."
                if match.reason == "same_employee_as_another_face"
                else "Too similar to more than one employee to be sure. No attendance recorded; retake the photo."
            )
            results.append(_result(face, "ambiguous", message, action))
            continue

        employee = employees.get(match.employee_id)
        if employee is None:  # template without an employee record
            results.append(_result(face, "unrecognized", "Not recognised as a registered employee. No attendance recorded.", action))
            continue
        identity = _identity(employee)
        if employee["status"] != "active":
            results.append(
                _result(face, "inactive_employee", "This employee is inactive. No attendance recorded.", action, **identity)
            )
            continue

        verification = {
            "model": engine.model_name,
            "metric": settings.face_distance_metric,
            "distance": match.distance,
            "threshold": settings.face_threshold,
            "verified": True,
            "liveness_checked": settings.face_anti_spoofing,
            "method": f"identification ({mode})",
            "ambiguity_margin": settings.face_ambiguity_margin,
            "at": now,
        }
        try:
            open_session = check_transition(db, employee, action, now)
            document = commit_punch(db, employee, action, verification, now, open_session)
        except AppError as err:
            status = STATE_STATUS.get(err.code, "processing_failed")
            results.append(_result(face, status, err.message, action, **identity))
            continue
        except PyMongoError as err:
            # This employee's punch was not stored. Others are unaffected.
            logger.error("Attendance write failed for one face (%s).", type(err).__name__)
            results.append(
                _result(face, "processing_failed", "Could not save this punch. Nothing was recorded; try again.", action, **identity)
            )
            continue
        recorded_at = document["punch_in_at"] if action == "punch_in" else document["punch_out_at"]
        results.append(
            _result(
                face,
                "verified_and_recorded",
                "Punch-in recorded." if action == "punch_in" else "Punch-out recorded.",
                action,
                attendance_status=document["status"],
                attendance_id=str(document["_id"]),
                recorded_at=recorded_at,
                **identity,
            )
        )

    summary = {key: 0 for key in ("recorded", "already_done", "not_checked_in", "unrecognized", "ambiguous", "poor_quality", "inactive", "failed")}
    for r in results:
        summary[SUMMARY_KEYS[r["status"]]] += 1
    recorded = summary["recorded"]
    status = "completed" if recorded == len(results) else "partial" if recorded else "none_recorded"

    warnings = []
    if candidates.skipped_incompatible or candidates.skipped_invalid:
        count = candidates.skipped_incompatible + candidates.skipped_invalid
        warnings.append(
            f"{count} employee face registration(s) were made with different settings or are damaged and cannot be "
            "recognised until the face is registered again."
        )
    if not candidates.employee_ids:
        warnings.append("No employee has a registered face yet.")

    return {
        "request_id": uuid.uuid4().hex,
        "mode": mode,
        "action": action,
        "status": status,
        "image_width": width,
        "image_height": height,
        "faces_detected": len(faces),
        "faces_processed": len(usable),
        "results": results,
        "summary": summary,
        "warnings": warnings,
    }
