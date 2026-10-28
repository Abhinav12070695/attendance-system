# Architecture (version 2)

The design of the Field Worker Attendance Tracking System and the reasons behind its main
decisions. Version 2 adds employee self-service, refresh-token sessions, an attendance
policy, reports, corrections, an audit log and the dark glass interface.

## System overview

```
 Browser (React SPA)                         FastAPI backend                               MongoDB
 ┌────────────────────────┐  /api/* JSON    ┌──────────────────────────────────────┐    ┌────────────────┐
 │ Admin: Dashboard,      │ ──────────────▶ │ routers/ auth users employees         │──▶ │ users          │
 │ Employees (+wizard),   │  Bearer access  │          attendance me dashboard      │    │ sessions       │
 │ Records, Station,      │  token (memory) │          reports admin_settings       │    │ employees      │
 │ Reports, Users,        │                 │ services/ attendance policy reporting │    │ face_templates │
 │ Settings               │  HttpOnly       │           sessions audit face images  │    │ attendance     │
 │ Employee: My dashboard,│  refresh cookie │ deps.py: user, admin, linked employee │    │ settings       │
 │ Mark attendance,       │  (/api/auth)    └───────────────────┬──────────────────┘    │ audit_logs     │
 │ History, Profile       │                                     │                       └────────────────┘
 └────────────────────────┘                  DeepFace (Facenet512 + MTCNN), one image
   Vite dev server proxies /api              at a time in a worker thread      photos: storage/uploads/employees/<id>.jpg
```

All face processing runs on the backend. The browser only captures a JPEG and uploads it.

## Directory structure

```
attendance-system/
├── start-all.bat              one-click start on Windows (backend + frontend + browser)
├── backend/
│   ├── app/
│   │   ├── main.py            app factory, CORS, security headers, error handlers, health, meta
│   │   ├── config.py          settings from backend/.env (fails fast on unsafe values)
│   │   ├── db.py              MongoClient and idempotent index creation
│   │   ├── deps.py            current user (JWT + session + revocation), require_admin, linked employee
│   │   ├── security.py        bcrypt, JWT, refresh-token hashing, Aadhaar HMAC
│   │   ├── ratelimit.py       sliding-window limiters (login, refresh, punch)
│   │   ├── schemas.py         Pydantic request/response models and validators
│   │   ├── serializers.py     Mongo document → API response (strips secrets)
│   │   ├── routers/           auth, users, employees, attendance, me, dashboard, reports, admin_settings
│   │   └── services/          attendance, group_attendance, face, face_matching, idempotency,
│   │                          policy, reporting, sessions, audit, images
│   ├── tests/                 pytest (mongomock + fake face engine), incl. test_acceptance.py,
│   │                          test_group_attendance.py, test_face_matching.py
│   └── tests_integration/     real MongoDB (MONGO_TEST_URI); real DeepFace group pipeline (FACE_SAMPLES_DIR)
├── frontend/src/
│   ├── lib/                   api client (in-memory token, refresh), types, zod rules, formatting
│   ├── auth/                  AuthContext (restore via refresh, renewal, cross-tab sign-out)
│   ├── components/ui/         design-system primitives (button, input, field, panel, badge,
│   │                          dialog, menu, tabs, table, misc) on Radix UI
│   ├── components/            layout (AppShell, brand, ambient light), CameraCapture,
│   │                          attendance (PunchFlow, ShiftDial, status badges),
│   │                          GroupCapture (GroupPunchFlow, FaceOverlay, results), Toast
│   ├── pages/admin/           Dashboard, Employees, EmployeeWizard, EmployeeDetail, AttendanceRecords,
│   │                          PunchStation, Reports, Users, Settings
│   ├── pages/employee/        MyDashboard, MarkAttendance, MyHistory
│   ├── pages/auth/            Login, Setup
│   └── test/                  vitest suites
├── frontend/e2e/              Playwright: 10 viewports × every page, and workflows
├── scripts/                   setup-backend.bat, start-*.bat, setup_env.py, init_db.py, calibrate_faces.py
├── deploy/                    docker-compose.yml (MongoDB + app + Caddy), Caddyfile
└── docs/
```

## MongoDB collections

| Collection | Important fields | Indexes |
|---|---|---|
| `users` | `username`, `full_name`, `email?`, `password_hash` (bcrypt 12), `role` (`admin`/`user`), `is_active`, `employee_id?` (ObjectId), `token_version`, timestamps | unique `username`; unique `email` when a string; unique `employee_id` when an ObjectId (one account per employee) |
| `sessions` | `user_id`, `token_hash` (SHA-256 of the refresh token), `family_id`, `expires_at`, `revoked_at`, `rotated_at`, `user_agent` | unique `token_hash`; `user_id`; `family_id`; TTL on `expires_at` |
| `employees` | `emp_code`, `name`, `status`, `aadhaar_hash?` (HMAC), `aadhaar_last4?`, `has_photo`, `has_face`, `face_registered_at?`, `created_at`, `updated_at`, `deactivated_at?` | unique `emp_code`; `name`; `status` |
| `face_templates` | `employee_id`, `model`, `metric`, `detector`, `embedding`, timestamps | unique `employee_id` |
| `attendance` | `employee_id`, `emp_code`, `employee_name` (denormalised), `punch_date` (local date), `day_key` (`<employee>:<date>`), `status` (`open`/`completed`/`incomplete`), `punch_in_at`, `punch_out_at?`, `punch_in_verification`, `punch_out_verification?`, `correction?`, timestamps | `{employee_id, punch_in_at}`; `punch_date`; `{status, punch_in_at}`; **unique `employee_id` where `status = open`**; **unique `day_key` when a string** |
| `settings` | `attendance_policy` document; first-run setup lease | `_id` |
| `audit_logs` | `at`, `actor_id`, `actor_name`, `action`, `summary`, `target_type`, `target_id` | `at` descending |
| `idempotency_keys` | `_id` = `<user id>:<scope>:<client key>`, `request_hash` (SHA-256 of action, mode/employee and the photo's hash), `state` (`in_progress`/`completed`), `response` (the API response as sent), `created_at`, `expires_at` | `_id`; TTL on `expires_at` (`IDEMPOTENCY_RETENTION_HOURS`) |

Notes:

- All timestamps are stored in UTC at millisecond precision; `punch_date` is the calendar day
  of the punch-in in `APP_TIMEZONE`.
- `day_key` exists only on records created by version 2, so older data that has several
  sessions on one day does not break the unique index. The service also checks for an existing
  same-day record before inserting.
- Attendance keeps the employee's code and name so history survives renames (renames update
  them) and deactivation. Employees are never deleted.
- Aadhaar is optional; the plaintext number is never stored.

## Authentication and sessions

- **Sign-in** (`POST /api/auth/login`) checks bcrypt, then creates a `sessions` document and
  returns a **15-minute access token** (JWT with `sub`, `role`, `tv`, `sid`) in the body. The
  refresh token goes into the `fa_refresh` cookie: `HttpOnly`, `SameSite=Strict`,
  `Path=/api/auth`, `Secure` when `COOKIE_SECURE=true`.
- **The web app keeps the access token in memory only.** On page load it calls
  `POST /api/auth/refresh` to get one; about a minute before expiry it renews it. A request that
  gets 401 is retried once after a refresh.
- **Rotation and reuse detection:** every refresh marks the old session rotated and creates a
  new one in the same family (same absolute expiry, `REFRESH_TOKEN_DAYS`). Presenting a rotated
  token within 30 seconds returns `REFRESH_RACE` (two tabs refreshing at once; the client
  retries). Later, it is treated as theft and the whole family is revoked.
- **CSRF:** the cookie is accepted only by `/auth/refresh` and `/auth/logout`, which also
  require `X-Requested-With: fetch`; `SameSite=Strict` blocks cross-site sending.
- **Revocation:** every authenticated request checks that the user is active, `token_version`
  matches and the session family is alive. Logout revokes the family. Role, status, password and
  employee-link changes bump `token_version` and revoke all of that user's sessions. Changing
  your own password keeps only the current device signed in. Sign-out is broadcast to other tabs.
- **First-run setup** is allowed only while no administrator exists and is claimed atomically
  with a 120-second lease, so concurrent requests cannot create two administrators.
- **Authorisation:** `require_admin` on every administrative route. `/api/me/*` resolves the
  employee from the signed-in account (`deps.get_current_employee`) and never accepts an
  employee ID. Photos are served to administrators or to their owner only.

## API

All under `/api`. Errors are `{"detail", "code", ...}` with proper status codes; validation
errors add `errors: [{field, message}]`. OpenAPI docs at `/docs`.

| Area | Endpoints |
|---|---|
| Health | `GET /health`, `GET /meta` |
| Auth | `GET /auth/setup-status`, `POST /auth/setup`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/change-password` |
| Users (admin) | `GET/POST /users`, `GET/PATCH /users/{id}` (role, status, password reset, `employee_id` link) |
| Employees (admin) | `GET /employees` (search, status, face, sort, order, page), `POST /employees`, `GET/PATCH /employees/{id}`, `POST /employees/face-check`, `POST/DELETE /employees/{id}/face`, `POST /employees/{id}/photo`, `GET /employees/{id}/photo` (admin or owner) |
| Attendance (admin) | `POST /attendance/punch` (station, one chosen employee), `POST /attendance/capture/detect` (face boxes only), `POST /attendance/capture` (identify everyone in a photo, see below), `GET /attendance/employee/{id}/status`, `GET /attendance` (search, from, to, status incl. `corrected`, employee, sort, page), `POST /attendance/{id}/correct`, `GET /attendance/export.csv` |
| Self-service | `GET /me/attendance/status`, `POST /me/attendance/punch`, `GET /me/attendance`, `GET /me/attendance/summary?month=` |
| Dashboard (admin) | `GET /dashboard/summary?date=` |
| Reports (admin) | `GET /reports/monthly?month=&search=&page=`, `GET /reports/monthly.csv` |
| Settings (admin) | `GET/PUT /settings/attendance-policy`, `GET /audit-logs` |

Punch endpoints (`/attendance/punch`, `/attendance/capture`, `/me/attendance/punch`) accept an
optional `Idempotency-Key` header (8–100 of `A-Z a-z 0-9 - _`). See *Idempotent punches* below.

### Camera capture contract

`POST /attendance/capture/detect` — form `image`. Detection only; nothing is identified or stored.

```json
{"request_id": "…", "image_width": 1024, "image_height": 337, "faces_detected": 4,
 "usable_faces": 4, "max_faces": 10,
 "faces": [{"face_index": 1, "bounding_box": {"x": 52, "y": 70, "width": 74, "height": 96},
            "usable": true, "issue": null, "message": "Face found."}]}
```

`POST /attendance/capture` — form `image`, `action` (`punch_in`/`punch_out`), `mode`
(`multi` default, or `single` = exactly one usable face); header `Idempotency-Key`.

```json
{"request_id": "…", "mode": "multi", "action": "punch_in", "status": "partial",
 "image_width": 1024, "image_height": 337, "faces_detected": 2, "faces_processed": 2,
 "results": [
   {"face_index": 1, "bounding_box": {"x": 52, "y": 70, "width": 74, "height": 96},
    "status": "verified_and_recorded", "employee_id": "…", "emp_code": "FW-001",
    "employee_name": "…", "attendance_action": "punch_in", "attendance_status": "open",
    "attendance_id": "…", "recorded_at": "2026-10-20T03:30:00.123Z", "message": "Punch-in recorded."},
   {"face_index": 2, "bounding_box": {…}, "status": "unrecognized", "employee_id": null,
    "emp_code": null, "employee_name": null, "attendance_action": "punch_in",
    "attendance_status": null, "attendance_id": null, "recorded_at": null,
    "message": "Not recognised as a registered employee. No attendance recorded."}],
 "summary": {"recorded": 1, "already_done": 0, "not_checked_in": 0, "unrecognized": 1,
             "ambiguous": 0, "poor_quality": 0, "inactive": 0, "failed": 0},
 "warnings": []}
```

- `face_index` is a frame-local label (left to right), never an identity. Boxes are pixels of
  the processed image (`image_width` × `image_height`, after downscaling to `IMAGE_MAX_SIDE`),
  not mirrored.
- Per-face `status`: `verified_and_recorded`, `already_checked_in`, `already_completed` (day
  already complete or closed as incomplete), `not_checked_in` (punch-out with nothing open),
  `unrecognized`, `ambiguous`, `poor_face_quality`, `inactive_employee`, `verification_failed`
  (anti-spoofing), `processing_failed` (database error for that person; nothing stored for them).
- Request `status`: `completed` (every face recorded), `partial` (some), `none_recorded`. A
  processed request is HTTP 200 even when nothing was recorded.
- Request-level errors stop **before any write**: `NO_FACE` (422), `TOO_MANY_FACES` (422),
  `MULTIPLE_FACES`/`POOR_FACE_QUALITY` (422, single mode), image errors (413/415/422),
  `FACE_ENGINE_ERROR`/`FACE_BUSY` (503), `IDEMPOTENCY_KEY_REUSED` (422),
  `REQUEST_IN_PROGRESS` (409), `INVALID_IDEMPOTENCY_KEY` (422).
- Never returned: embeddings, match distances, other employees' data. The client cannot send an
  employee ID, score or status; any such field is ignored.

## Group identification (multi-face pipeline)

`services/group_attendance.py` (attendance) and `services/face_matching.py` (matching):

1. **Detect and embed** every face in one DeepFace `represent` call (detector and model run once
   per photo), capped at `FACE_MAX_PER_FRAME + 1` embeddings so a crowd photo cannot cause
   unbounded work; more than the maximum is refused. Inside the single face-processing slot.
2. **Prepare:** merge duplicate detections (IoU > 0.6), number faces left to right, clip boxes,
   flag unusable faces (confidence < `FACE_MIN_DETECTION_CONFIDENCE`, shorter side <
   `FACE_MIN_SIZE_PX`, touching the border, invalid embedding).
3. **Candidates:** every stored template made with the configured model and metric; others are
   skipped and reported as a warning (they never match). Vectors are L2-normalised once.
4. **Match** (vectorised distance matrix): per face, unrecognized if the best distance >
   `FACE_THRESHOLD`; ambiguous if the second-best *different* employee is within
   `FACE_AMBIGUITY_MARGIN`; otherwise a tentative match. Then **one employee per photo**: among
   faces claiming the same employee, the closest keeps it only if it is closer than all others
   by at least the margin; the rest become ambiguous. Losers are never reassigned to their
   second-best employee (that candidate already failed the margin test, so an "optimal"
   assignment would force identities). Ties are broken by employee ID for determinism.
5. **Attendance per face, isolated:** for each matched, active employee, re-read state
   (`check_transition`) and write with `commit_punch`, the same constraint-guarded operations as
   a single punch. Rule refusals map to per-face statuses; a `PyMongoError` for one employee
   becomes `processing_failed` for that face only. There is no cross-employee transaction on
   purpose: one employee's problem must not undo another's committed punch.
6. **Audit:** one `attendance.capture` entry with the employee codes recorded and the face count
   (no names, images or embeddings). If the audit write fails, the committed punches are still
   reported as recorded.

### Idempotent punches

`services/idempotency.py`. The key is scoped to the account and endpoint. First request:
insert `{state: in_progress}` (unique `_id`), process, store the serialised response. Same key,
same request hash: completed → the stored response with `Idempotent-Replayed: true`; in progress
and younger than 2 minutes → `409 REQUEST_IN_PROGRESS`; older → taken over atomically and
processed. Same key, different request (other photo, action, mode or employee) →
`422 IDEMPOTENCY_KEY_REUSED`. If processing raises, the key is released so the retry is
processed again; anything already written is still protected by the unique indexes and
conditional updates. If storing the response fails after the punches were committed, the
committed result is still returned. The web app creates one key per photo and action and reuses
it for **Try again**.

## Attendance policy and consistency

Rules live in `services/attendance.py` and `services/policy.py`:

1. **Cheap checks first:** employee exists and is active (punch-in), no open session, no
   session today; open session exists (punch-out).
2. **Face verification** (CPU-heavy, no writes yet). Failure records nothing.
3. **Atomic write:** punch-in inserts with `day_key`. The two unique indexes reject a
   concurrent duplicate, which becomes a `409`. Punch-out is a conditional
   `find_one_and_update({_id, status: "open"})`, so it closes a session exactly once.

- **Stale sessions:** before attendance is read or written, open sessions older than
  `max_session_hours` become `incomplete` (`close_stale_sessions`).
- **Corrections:** `POST /attendance/{id}/correct` sets a punch-out on an open or incomplete
  session. It must be after punch-in, not in the future and within 24 h. It stores
  `correction {by, by_name, at, note, previous_status}` and writes an audit entry.
- **Policy document:** `work_start?`, `work_end?`, `grace_minutes`, `working_days`,
  `holidays[]`, `max_session_hours`. The definitions of expected, present, late, absent and
  incomplete are in the `policy.py` docstring and README section 7.
  `services/reporting.py` implements them once for the dashboard, reports and employee
  summaries. Employee expectation uses `created_at` and `deactivated_at`.

## Face verification

- **Model:** Facenet512. **Detector:** MTCNN. **Metric:** cosine. **Threshold:** 0.30. All are
  configurable. MTCNN replaced OpenCV after OpenCV reported false extra faces on real portraits.
- **Pre-check:** `POST /employees/face-check` decodes the image, requires exactly one face, and
  returns quality hints (size, brightness, contrast) without storing anything or returning
  biometric data. The registration wizard uses it before enrolment.
- **Multiple faces:** detections smaller than 20 % of the main face are ignored; a comparable
  second face is rejected.
- **Concurrency:** endpoints are synchronous, so FastAPI runs them in worker threads and the
  event loop is never blocked. One image is processed at a time behind a lock; a request waits
  at most `FACE_QUEUE_TIMEOUT_SECONDS`, then gets `FACE_BUSY` (or `FACE_ENGINE_LOADING` during
  start-up). Models load once, in the background, at start-up.
- **Measured separation** (real public sample photos): same person 0.07–0.27; different people
  ≥ 0.53.
- **Liveness is separate:** optional MiniFASNet check (`FACE_ANTI_SPOOFING`), fail-closed.
  Without it, a printed photo or screen can match. In group mode the check runs on every face
  and is matched to detections by box overlap; a face without an overlapping "real" result is
  `verification_failed`. Group mode is identification, not liveness detection.

## Frontend

- **Design system:** a dark glass theme. Tokens are CSS variables in `src/index.css`: deep navy
  background, ink/muted/subtle text, blue (`#638cff`) and violet (`#9270ff`) accents, and
  success, warning and danger colours. Every text pairing was checked against WCAG AA on the
  lightest glass surface. `.glass` is the frosted panel (blur 18 px, 12 px on touch devices),
  `.glass-strong` the less transparent overlay surface for dialogs, menus and the drawer, and
  `.field` the recessed input. There are opaque fallbacks for browsers without
  `backdrop-filter` and for `prefers-reduced-transparency`. A fixed two-glow ambient layer sits
  behind everything. The radius hierarchy is control 10 px, tile 14 px, panel 18 px. Manrope
  (bundled locally) with tabular figures.
- **Components** (`components/ui/`): shadcn-style wrappers on Radix (Dialog, AlertDialog,
  DropdownMenu, Tabs, Tooltip, Checkbox, Switch) with `class-variance-authority` variants. Native
  `<select>` is used deliberately because it is the most usable picker on phones.
- **Forms:** React Hook Form + Zod; rules in `lib/validation.ts` mirror the backend's;
  server field errors are mapped back onto fields.
- **Layout:** collapsible translucent sidebar (remembered per browser) and floating top bar with
  breadcrumbs, a live clock and the account menu. Below 1024 px administrators get a drawer and
  employees a bottom tab bar within thumb reach. Tables become card lists below 768 px.
- **Signature element:** the shift dial on the employee dashboard. Its ring fills as the
  shift progresses against the configured work hours, with the live time inside. The punch flow
  shows numbered steps (capture → verify → recorded) and a scan line while the server verifies.
- **Punch station modes:** a radio-group selector ("One person" / "Group", `?mode=group`).
  `GroupPunchFlow` previews faces via `/capture/detect`, draws `FaceOverlay` boxes on the
  captured still (positions from `lib/faceGeometry.ts`: object-fit contain maths, recomputed by a
  `ResizeObserver`; a `mirrored` option flips boxes, not labels), then posts `/capture` with an
  `Idempotency-Key`. Detection and results are stored together with the photo they belong to and
  shown only while that photo is on screen; late answers for an older photo are ignored. Result
  rows and boxes highlight each other. A request error shows no success state; a network or
  server error says the outcome is unknown and offers **Try again** with the same key.
- **Data:** TanStack Query. Pages refetch from the server after every change, so the UI always
  shows persisted state; attendance status queries are never cached.

## Progress summary

**Status:** version 2 complete (see `docs/AUDIT.md` pass 4); group attendance added
(pass 5).

Open items that need resources outside the development environment: running the integration
suite against a real MongoDB, testing on physical devices, evaluating anti-spoofing with real
attack samples, building the Docker image and deploying.
