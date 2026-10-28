# Field Worker Attendance Tracking System

A web application for recording field-worker attendance with face verification.
Administrators register employees, their photos and face data. Employees sign in on their
own phone and punch in and out with a selfie, or an administrator punches them in at a shared
camera station, one person at a time or several people from one group photo. The server checks
every face against the registered faces before it records anything. Administrators get a live dashboard, searchable records, monthly reports and CSV
exports. The interface is a dark glass design that works on phones, tablets, laptops and
large monitors.

- **Frontend:** React 18, TypeScript, Vite 6, Tailwind CSS, Radix UI primitives (shadcn-style
  components), React Hook Form + Zod, TanStack Query, React Router 7, Recharts, Lucide icons
- **Backend:** Python, FastAPI, Pydantic v2, PyMongo, Uvicorn
- **Database:** MongoDB (local Community Server or MongoDB Atlas)
- **Face verification:** DeepFace with the Facenet512 model, the MTCNN detector and cosine
  distance; optional MiniFASNet anti-spoofing

More detail: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (design, data model, API, rules)
and [`docs/AUDIT.md`](docs/AUDIT.md) (what was checked, fixed and verified).

---

## Contents

1. [What you need](#1-what-you-need)
2. [Set up MongoDB](#2-set-up-mongodb)
3. [Set up the backend](#3-set-up-the-backend)
4. [Start the app](#4-start-the-app)
5. [First run](#5-first-run)
6. [Upgrading from version 1](#6-upgrading-from-version-1)
7. [How the app works](#7-how-the-app-works)
8. [Use the app from your phone on the same Wi-Fi](#8-use-the-app-from-your-phone-on-the-same-wi-fi)
9. [Production deployment](#9-production-deployment)
10. [Configuration reference](#10-configuration-reference)
11. [Anti-spoofing (optional)](#11-anti-spoofing-optional)
12. [Running the tests](#12-running-the-tests)
13. [Troubleshooting](#13-troubleshooting)
14. [Test results and known limitations](#14-test-results-and-known-limitations)
15. [Security and privacy](#15-security-and-privacy)

Commands are for **Windows PowerShell**. Run them from the project folder
(`attendance-system`) unless a step says otherwise.

---

## 1. What you need

| Software | Required? | Version | Notes |
|---|---|---|---|
| Python | Required | **3.12** (3.10 and 3.11 also work) | **Not 3.13**: TensorFlow 2.18 (used by DeepFace) has no 3.13 build. From python.org; tick **"Add python.exe to PATH"**. |
| Node.js | Required | 20, 22 or 24 | From nodejs.org. Includes npm. |
| MongoDB | Required | Community Server 7 or 8, or a free Atlas cluster | |
| Microsoft Visual C++ Redistributable (x64) | Required on Windows | Latest | TensorFlow needs it. Usually already installed; check *Installed apps* for "Visual C++ … Redistributable (x64)". |
| Internet | Required once | | Packages (about 1 GB) and the face model (about 95 MB) download on first setup and start. |
| MongoDB Compass | Optional | | Only for looking at the data. |
| VS Code | Optional | | The project includes ready-made tasks (section 4). |

Nothing here needs a paid service. Check the versions:

```powershell
py -3.12 --version
node --version
```

---

## 2. Set up MongoDB

**Local (recommended):** install *MongoDB Community Server* from mongodb.com with the default
"Install MongoDB as a Service" option. It then runs at `mongodb://localhost:27017`, the default
in the configuration, and starts with Windows. Check it in **Services → MongoDB Server**.

**MongoDB Atlas:** create a free cluster, add a database user, allow your IP under *Network
Access*, and put the `mongodb+srv://…` string into `MONGO_URI` in `backend\.env` (section 3).

The app creates its collections and indexes itself. **Never expose MongoDB to the
internet**: only the backend should be able to reach it.

---

## 3. Set up the backend

**One command (Windows):**

```powershell
scripts\setup-backend.bat
```

It creates the Python virtual environment (`backend\.venv`), installs the packages, creates
`backend\.env` with fresh random secrets, and prepares the database. It is safe to run again:
it never replaces an existing `backend\.env` and never deletes data. Expect
**"Database 'attendance_system' is ready"** at the end.

**Or step by step:**

```powershell
cd backend
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
pip install -r requirements-face.txt      # face recognition (large download)
cd ..
python scripts\setup_env.py               # creates backend\.env with random secrets
python scripts\init_db.py                 # checks MongoDB and creates indexes (safe to repeat)
```

If you use Atlas, edit `MONGO_URI` in `backend\.env`. The backend **refuses to start** if
`JWT_SECRET` or `AADHAAR_PEPPER` are missing, too short or still the placeholders, and tells
you why.

---

## 4. Start the app

**Easiest:** double-click **`start-all.bat`** in the project folder. It opens two windows
(backend and frontend) and then the browser at **http://localhost:5173**. Close the two
windows to stop the app. If the backend is not set up yet, it runs `setup-backend.bat` first.

**Two windows yourself:**

```powershell
scripts\start-backend.bat        # window 1: API on http://127.0.0.1:8000
scripts\start-frontend.bat       # window 2: web app on http://localhost:5173
```

`start-frontend.bat` runs `npm install` each time (a few seconds when nothing changed), so new
packages arrive automatically after an update.

**From VS Code:** **File → Open Folder…** → `attendance-system`. Then **Terminal → Run Task…
→ Setup backend (first time)** once, and **Ctrl+Shift+B** (*Start app*) every time. To stop,
choose **Terminal → Terminate Task… → All Running Tasks**. You can also type the commands
above in VS Code's terminal (**Terminal → New Terminal**).

Check **http://127.0.0.1:8000/api/health**:

- `"database":"ok"`: MongoDB is connected.
- `"face_engine":"loading"`, then `"ready"`: the face models are loading (the first start also
  downloads them). `"not_installed"` means `requirements-face.txt` did not install.

API documentation (OpenAPI) is at **http://127.0.0.1:8000/docs**.

---

## 5. First run

1. Open http://localhost:5173. With no administrator yet, the app shows **Create the
   administrator account** (password of at least 10 characters). This page disappears once an
   administrator exists; there are no default passwords.
2. **Settings → Attendance policy:** choose working days, optional work hours (needed for
   late tracking), grace period and holidays. Save.
3. **Employees → Register employee:** a four-step wizard.
   1. **Details:** Employee ID (e.g. `FW-0001`), name and an optional Aadhaar number.
   2. **Photo:** camera or upload, then **Check photo**. The server confirms exactly one clear
      face and gives hints about light and size.
   3. **Sign-in:** optionally create the employee's own account (username and a temporary
      password).
   4. **Review:** confirm. If a step fails (for example the face cannot be enrolled), the
      saved parts are kept and you retry only what failed.
4. Employees sign in with their account and use **Mark attendance**. Or use **Punch station**
   on a shared device: find the employee, take a photo, **Verify and punch in**.

---

## 6. Upgrading from version 1

Your data is kept: employees, faces, photos, accounts and attendance all carry over.

1. Stop the backend and frontend.
2. Keep two things from your current folder: **`backend\.env`** (your secrets) and
   **`backend\storage\`** (employee photos).
3. Extract the new zip to a **new folder**, then copy those two into the same places in it.
   (Extracting over the old folder would leave behind source files that version 2 removed.)
4. Run **`scripts\setup-backend.bat`**. It reuses your `.env` and adds the new database
   indexes; no records are deleted.
5. Start the app as usual. Everyone signs in again once (sign-in sessions changed).

What changes for existing data:

- Former "User" (operator) accounts become **employee** accounts. They see a message until an
  administrator links each one to an employee record (**User accounts → Edit → Employee
  record**), or the administrator can deactivate them. Punching for others now happens at the
  **Punch station**, which is for administrators.
- A session left open for longer than *Close as incomplete after* (default 16 hours) is shown
  as **Incomplete**. An administrator can record the missing punch-out with a note.
- The old `ACCESS_TOKEN_MINUTES` setting is ignored; see section 10 for the new session
  settings.

**Adding group attendance to an existing version 2 installation:** follow the same steps 1–5.
No data changes; the backend adds one small collection (`idempotency_keys`, cleaned up
automatically). The new settings (section 10) have safe defaults, so your `backend\.env` needs
no edits. Nobody has to sign in again.

---

## 7. How the app works

### Roles

| | Administrator | Employee |
|---|---|---|
| Pages | Dashboard, Employees, Attendance records, Punch station, Reports, User accounts, Settings, Profile | My dashboard, Mark attendance, My history, Profile |
| Attendance | Punch any active employee in or out at the punch station; correct missing punch-outs | Punch themselves in and out; see only their own records |
| Data | Everything | Their own employee record, photo and attendance |

Permissions are enforced by the backend on every request. Hiding a menu item is only a
convenience: a direct API call without the right role gets `403`. The employee for a
self-service punch is always taken from the signed-in account on the server, never from
the request.

### Attendance rules

- **One session per employee per day** (in `APP_TIMEZONE`). After punching out, the day is
  complete. A second punch-in that day is refused.
- **Punch-in** needs an active employee with a registered face and no open session.
  **Punch-out** needs an open session and still works after deactivation.
- **Nothing is recorded unless the face matches.** The server takes the time from its own
  clock; the browser never sends a time.
- **Overnight shifts:** a session belongs to the day of its punch-in and can be punched out the
  next day, up to *Close as incomplete after* hours.
- **Missing punch-out:** after that many hours the session becomes **Incomplete** (no
  duration). The employee can punch in on later days. An administrator can **Correct** it on
  the Attendance records page: punch-out time plus a note. The correction is shown on the record
  and written to the audit log.
- **Duplicate and concurrent requests** cannot create two sessions or close one twice; MongoDB
  unique indexes and conditional updates enforce this.

### How days are counted (dashboard, reports, employee summaries)

| Term | Definition |
|---|---|
| Expected | An employee whose record existed that day and who was active on it |
| Present | Expected and had a session that day (any status) |
| Late | Only when a work start time is set: punched in after start + grace, on a working day |
| Absent | Expected, no session, on a **working day that has ended**: a past date, or today after the work end time. Before that, they are "not yet in" |
| Incomplete | Session without punch-out, closed after the configured hours |
| Attendance rate | Present ÷ expected, working days only |

Non-working days and holidays never count as absences. Dashboard and reports explain when
a figure is not available (for example, no absences while the day is in progress).

### Camera modes at the punch station

The punch station has two modes (switch at the top of the page; the address remembers it, so
`/attendance/station?mode=group` can be bookmarked on a kiosk):

| Mode | How it works | Use it when |
|---|---|---|
| **One person** | Choose the employee, take their photo. The server compares it with **that** employee's registered face (1:1). The photo must show one person; with two or more the punch is refused ("Multiple people detected"). | Accuracy matters most, or people arrive one by one |
| **Group** | Choose *Punch in* or *Punch out*, take one photo of several people. The server finds every face (at most `FACE_MAX_PER_FRAME`, default 10), identifies each one among all registered employees (1:N) and punches each identified employee **separately**. | A crew arrives or leaves together |

Employees punching themselves on their own phone always use one-person verification: an account
can only record its own attendance.

**What you see in group mode:** after the photo is taken, boxes labelled **Face 1, Face 2, …**
(numbered left to right) show which faces were found, before anything is recorded. Check that
everyone is boxed, then press **Identify and punch in/out**. Each face then gets its own result,
and the box colours match: green recorded, amber already done or unclear, red not recognised or
unsure. Hovering or tabbing to a result highlights its box. A summary says whether the punch was
recorded for everyone, for some (**partial**), or for nobody.

**Group identification rules** (the server decides; the browser never sends who someone is):

- A face is **identified** only if its nearest registered employee is within `FACE_THRESHOLD`
  **and** the next-nearest employee is at least `FACE_AMBIGUITY_MARGIN` further away. Being the
  closest match is not enough.
- A face with no employee within the threshold is **Not recognised**. Nothing is recorded and
  nothing is created for that person (no employee, no face data, no attendance).
- A face about equally close to two employees (look-alikes) is **Unsure match**; nothing is
  recorded.
- One employee can be identified **at most once per photo**. If two faces match the same
  employee, the clearly closer face keeps the identity and the other is "Unsure match"; if
  neither is clearly closer, both are. A losing face is never moved to its second-best match.
- Faces that are too small, cut off at the edge, or blurry are **Face unclear** and are not
  identified.
- Inactive employees are recognised but not punched (**Inactive employee**).
- Each identified employee is punched on their own, with the same rules and database
  safeguards as a single punch: one person already punched in does not stop the others, and a
  failure for one person never undoes another's punch.
- More faces than `FACE_MAX_PER_FRAME`: the whole photo is refused; take smaller groups.

| Result for a face | Meaning |
|---|---|
| Punched in / Punched out | Identified and recorded (time from the server) |
| Already punched in / Done for today | Identified; their attendance already allows no new punch |
| Not punched in | Punch-out asked for, but there is no open punch-in |
| Not recognised | No registered employee matches closely enough |
| Unsure match | Matches more than one employee, or the same employee as another face |
| Face unclear | Too small, cut off or not clear enough to identify |
| Inactive employee | Recognised, but the employee record is inactive |
| Liveness check failed | Only with `FACE_ANTI_SPOOFING=true`: looked like a photo or screen |
| Not saved | A database error for this person; nothing was recorded for them; try again |

**Retrying is safe.** Every punch request (group, station and self-service) carries a request ID
(`Idempotency-Key`). If the connection drops after the server has recorded the punch, pressing
**Try again** with the same photo returns the original result instead of punching again. A new
photo gets a new ID; even then the database refuses a second session for the same day.

**Calibrating for your workforce.** The defaults (`FACE_THRESHOLD=0.30`,
`FACE_AMBIGUITY_MARGIN=0.05`) were checked only on public sample photos. With the consent of a
few employees, put several photos of each in `samples\<name>\` (taken at the station, in its
light) and run:

```powershell
cd backend; .\.venv\Scripts\Activate.ps1; cd ..
python scripts\calibrate_faces.py C:\path\to\samples
```

It prints same-person and different-person distances, the closest look-alike pair, and how many
photos the current settings would get wrong. Nothing is stored.

### Times

Stored in UTC and shown everywhere (screen and CSV) in `APP_TIMEZONE` (default
Asia/Kolkata). CSV columns name the timezone and include the offset, e.g.
`2026-10-17 09:05:12 +0530`. Spreadsheet formula characters at the start of a cell are escaped.

### Sessions

You stay signed in for up to 7 days (`REFRESH_TOKEN_DAYS`); sessions renew silently in the
background. Reloading the page keeps you signed in. Signing out ends the session on the server
and in other tabs. Changing your password signs out every other device. Deactivating an account,
or changing its role, password or employee link, signs that person out at once.

---

## 8. Use the app from your phone on the same Wi-Fi

The phone must reach your laptop over the network, and browsers only allow the camera on
`https://` pages or `http://localhost`.

1. Phone and laptop on the **same Wi-Fi** (not a guest network that isolates devices).
2. Start the backend as usual. It stays on `127.0.0.1`; the phone never talks to it directly.
3. Start the frontend in **LAN mode**: `scripts\start-frontend-lan.bat` (or
   `cd frontend; npm run dev:lan`). It serves HTTPS with a self-signed certificate and prints
   your laptop's Wi-Fi address.
4. Allow the port through Windows Firewall for **private networks only** (PowerShell as
   Administrator):
   ```powershell
   New-NetFirewallRule -DisplayName "Field Attendance dev (5173)" -Direction Inbound -Protocol TCP -LocalPort 5173 -Profile Private -Action Allow
   ```
   Remove it later with `Remove-NetFirewallRule -DisplayName "Field Attendance dev (5173)"`.
5. On the phone open **https://YOUR-ADDRESS:5173**. Accept the certificate warning the first
   time (*Advanced → Proceed* in Chrome, *Show details → visit this website* in Safari).
6. Sign in as an employee, open **Mark attendance**, and allow camera access.

LAN mode is for testing on your own network. Stop it with Ctrl+C when finished.

---

## 9. Production deployment

The backend can serve the built web app itself (`SERVE_FRONTEND_DIR`), so browser and API
share one address. Put an HTTPS reverse proxy in front.

### Option A: Docker Compose on a Linux server (MongoDB + app + automatic HTTPS)

```bash
python3 scripts/setup_env.py                   # backend/.env with real secrets
DOMAIN=attendance.example.com docker compose -f deploy/docker-compose.yml up -d --build
```

MongoDB has no published port. The app runs as a non-root user with a health check and sets
`COOKIE_SECURE=true`. Caddy obtains and renews the HTTPS certificate. Back up the
`mongo-data` and `uploads` volumes.

### Option B: without Docker

```powershell
cd frontend; npm ci; npm run build            # creates frontend\dist
cd ..\backend
# backend\.env:  SERVE_FRONTEND_DIR=../frontend/dist   and   COOKIE_SECURE=true
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --proxy-headers --forwarded-allow-ips 127.0.0.1
```

Then put Caddy, Nginx or IIS in front for HTTPS, proxying to `127.0.0.1:8000`
(`deploy/Caddyfile`).

### Option C: frontend and API on different hosts

```powershell
$env:VITE_API_BASE_URL = "https://api.example.com/api"; npm run build
# backend\.env:  CORS_ORIGINS=https://attendance.example.com   COOKIE_SECURE=true
```

The refresh cookie is `SameSite=Strict`, so the two hosts must share a registrable domain
(e.g. `app.example.com` and `api.example.com`). Same-origin hosting (A or B) is simpler.

### Production checklist

- HTTPS everywhere, and `COOKIE_SECURE=true`.
- Real random `JWT_SECRET` and `AADHAAR_PEPPER` (`scripts/setup_env.py`), never committed.
- `CORS_ORIGINS` lists only your real site origin(s); `*` is refused.
- `UPLOAD_DIR` on persistent, backed-up storage.
- MongoDB reachable only from the backend.
- Monitor `GET /api/health`.
- Run one backend process (rate limiting is per process; see section 14).

Nothing was deployed publicly as part of this work.

---

## 10. Configuration reference

`backend\.env` (template: `backend\.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `MONGO_URI` | `mongodb://localhost:27017` | Local or Atlas connection string |
| `MONGO_DB_NAME` | `attendance_system` | Database name |
| `MONGO_SERVER_TIMEOUT_MS` | `5000` | How long to wait for MongoDB |
| `JWT_SECRET` | *(required)* | ≥ 32 random characters; signs access tokens |
| `JWT_ALGORITHM` | `HS256` | |
| `ACCESS_TOKEN_TTL_MINUTES` | `15` | Access-token lifetime, 5–60. Renewed automatically |
| `REFRESH_TOKEN_DAYS` | `7` | Longest a sign-in lasts, 1–30 |
| `COOKIE_SECURE` | `false` | `true` in production (HTTPS-only refresh cookie) |
| `LOGIN_ATTEMPTS_PER_MINUTE` | `10` | Per client IP (also limits password changes per account) |
| `REFRESH_ATTEMPTS_PER_MINUTE` | `60` | Per client IP |
| `PUNCH_ATTEMPTS_PER_MINUTE` | `20` | Per account (employee or punch-station administrator) |
| `AADHAAR_PEPPER` | *(required)* | ≥ 16 random characters; key for Aadhaar hashing. Do not change after Aadhaar numbers are stored |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Exact allowed browser origins |
| `APP_TIMEZONE` | `Asia/Kolkata` | IANA timezone for display, CSV and session dates |
| `SERVE_FRONTEND_DIR` | *(unset)* | Path to `frontend/dist` to serve the web app from the backend |
| `UPLOAD_DIR` | `storage/uploads` | Employee photos (relative to `backend`) |
| `MAX_UPLOAD_MB` / `IMAGE_MAX_SIDE` | `5` / `1024` | Upload limit; images are downscaled to this |
| `FACE_MODEL` / `FACE_DETECTOR` / `FACE_DISTANCE_METRIC` / `FACE_THRESHOLD` | `Facenet512` / `mtcnn` / `cosine` / `0.30` | Face matching. Changing model or metric requires re-registering faces |
| `FACE_MIN_SECONDARY_AREA_RATIO` | `0.20` | Extra detections smaller than this share of the main face are ignored |
| `FACE_WARMUP` | `true` | Load face models in the background at startup |
| `FACE_QUEUE_TIMEOUT_SECONDS` | `30` | Faces are processed one at a time; longest wait before "busy, try again" |
| `FACE_ANTI_SPOOFING` | `false` | Photo/screen attack check (needs PyTorch, section 11) |
| `FACE_AMBIGUITY_MARGIN` | `0.05` | Group mode: the nearest employee must be at least this much closer than the next one (0–0.5) |
| `FACE_MAX_PER_FRAME` | `10` | Group mode: most faces in one photo (1–30); more are refused |
| `FACE_MIN_SIZE_PX` / `FACE_MIN_DETECTION_CONFIDENCE` | `48` / `0.90` | Group mode: smaller or less certain faces are "Face unclear" |
| `IDEMPOTENCY_RETENTION_HOURS` | `24` | How long a punch request ID is remembered for safe retries (1–168) |

Attendance policy (working days, hours, grace, holidays, incomplete-after) is set on the
**Settings** page and stored in the database.

`frontend\.env` (template: `frontend\.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `VITE_BACKEND_URL` | `http://127.0.0.1:8000` | Where the **dev server** forwards `/api` |
| `VITE_API_BASE_URL` | `/api` | API address **built into** the production app |

---

## 11. Anti-spoofing (optional)

Face matching alone **cannot** tell a live person from a printed photo or a phone screen.
`FACE_ANTI_SPOOFING=true` adds DeepFace's MiniFASNet presentation-attack check before any
registration or punch; suspected spoofs are refused and nothing is recorded.

```powershell
cd backend; .\.venv\Scripts\Activate.ps1
pip install -r requirements-antispoof.txt     # PyTorch, CPU build (~200 MB)
# backend\.env:  FACE_ANTI_SPOOFING=true
```

If it is enabled but PyTorch is missing, face operations are **refused** (fails closed).
Measured here on 21 genuine portrait photos: 18 accepted, **3 wrongly flagged**. Its ability
to catch real attacks **was not tested** (no attack images were available). Test it with your
own cameras before relying on it.

---

## 12. Running the tests

**Backend** (no MongoDB server or TensorFlow needed; uses an in-memory stand-in and a fake face
engine):

```powershell
cd backend; .\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
python -m pytest
```

`tests/test_acceptance.py` runs the brief's acceptance scenarios through the real API.
`tests/test_group_attendance.py` covers group photos: detection, identification, mixed
registered/unregistered faces (in both detector orders), partial success, idempotent retries
and concurrent requests. `tests/test_face_matching.py` tests the matching rules with known
distances.

**Group pipeline with the real face model** (optional; you provide consenting people's photos,
none are shipped): a folder with one sub-folder per person (at least two photos each) and an
optional `_unknown` sub-folder with someone not enrolled.

```powershell
$env:FACE_SAMPLES_DIR = "C:\path\to\samples"
python -m pytest tests_integration/test_real_face_pipeline.py -v
```

**Backend against a real MongoDB** (creates `attendance_it_<random>` and drops only that):

```powershell
$env:MONGO_TEST_URI = "mongodb://localhost:27017"
python -m pytest tests_integration -v
```

**Frontend:**

```powershell
cd frontend
npm run lint; npm run typecheck; npm test; npm run build
```

**Browser tests (layouts at 10 screen sizes, and workflows):** need the app running against a
separate database. Test records use IDs starting with `E2E-`, and no real photos are used.

```powershell
# Window 1: backend on a test database, with high rate limits for the test run only
cd backend; $env:MONGO_DB_NAME="attendance_e2e"; $env:LOGIN_ATTEMPTS_PER_MINUTE="1000"; $env:REFRESH_ATTEMPTS_PER_MINUTE="1000"
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
# Window 2
cd frontend; npm run dev
# Window 3 (first time: npx playwright install chromium)
cd frontend; npm run test:e2e
```

Screenshots of every page at every size go to `frontend\test-results\responsive\`.
Optional real-face group test: set `$env:E2E_GROUP_DIR` to a folder with `enrol\<name>.jpg`
(one photo per person) and `group.jpg` (those people, ideally with someone not enrolled).

**Real face check (manual):** register yourself with the camera, sign in as that employee,
punch in and out, then try to punch in as that employee with someone else's face (it must be
refused).

---

## 13. Troubleshooting

**`pip install` fails with `getaddrinfo failed`**: no internet or broken DNS on the PC. Check
`nslookup pypi.org`; if it says "Default servers are not available", set DNS to 8.8.8.8 /
1.1.1.1 in the network adapter settings, or use a phone hotspot.

**`pip install -r requirements-face.txt` finds no TensorFlow**: you are on Python 3.13.
Recreate `backend\.venv` with `py -3.12 -m venv .venv`.

**`ImportError: DLL load failed` when processing a face**: install the Microsoft Visual C++
Redistributable (x64) and restart.

**`Activate.ps1 cannot be loaded`**: run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

**`Invalid configuration in backend/.env`**: the message lists each problem. Usually run
`python scripts\setup_env.py`.

**"The database is unavailable"**: start MongoDB (**Services → MongoDB Server**). The app
recovers by itself once MongoDB is back.

**"The database is not fully set up"**: run `python scripts\init_db.py` for details (usually
duplicate data blocks a unique index). The app refuses requests until then, because without
those indexes duplicate attendance could be recorded.

**"Cannot reach the backend server"**: the backend is not running on port 8000.

**Port already in use**: another copy is running. Close its window, or in PowerShell
`Get-NetTCPConnection -LocalPort 8000` (or 5173) to find the process.

**Camera does not start**: use `http://localhost:5173` on the laptop or the HTTPS LAN address on
a phone; allow camera permission (camera icon in the address bar); close other apps using the
camera. **Upload photo** always works as a fallback.

**"Your account is not linked to an employee record"**: an administrator links it on
**User accounts → Edit → Employee record**.

**"No face was detected" / "More than one face"**: face the camera in good light, alone in the
frame. **"The face did not match"** for the right person: retake in better light, or re-register
with a clearer reference photo. Raising `FACE_THRESHOLD` also raises the risk of accepting the
wrong person.

**Group photo: someone is "Not recognised"**: they are not registered, their face is
turned away or too small, or the light differs a lot from their registration photo. Retake with
everyone facing the camera, or punch them in one-person mode. **"Unsure match"** for two
look-alikes: punch them one by one in one-person mode. Lowering `FACE_AMBIGUITY_MARGIN` or raising
`FACE_THRESHOLD` makes wrong identities more likely; run `scripts\calibrate_faces.py` first.

**"More than 10 faces are in the photo"**: take the group in smaller parts, or raise
`FACE_MAX_PER_FRAME` (each face adds processing time).

**"The face models are still loading"**: wait a minute after starting the backend (the first
start downloads them).

---

## 14. Test results and known limitations

Results of the final run of this version (details in `docs/AUDIT.md`, pass 5):

| Check | Result |
|---|---|
| Backend tests (`pytest`: acceptance scenarios, group photos, matching rules) | **200 passed** |
| Group pipeline with the real face model (public sample photos) | **3 passed**: 3 enrolled people + 1 stranger in one photo, stranger not recognised, repeat records nothing new |
| Backend MongoDB integration suite | Dry run against the in-memory stand-in: 12 passed, 5 skipped. **Not run against a real MongoDB here** |
| Frontend unit tests (`vitest`) | **60 passed** |
| ESLint, TypeScript (app and browser tests), Ruff, production build | **Clean** |
| Browser tests (Playwright, Chromium, dev server): every page at 10 screen sizes incl. group mode, 13 workflows incl. a real-face group punch | **190 passed** |
| Same browser tests in production mode (backend serves the built app, CSP on) | **190 passed** (full suite incl. real-face group punch) |
| Dependency audit (`npm audit --omit=dev`) | **0 vulnerabilities** in production dependencies |

Viewports: 320×568, 375×667, 430×932, 768×1024, 1366×768, 1920×1080, and landscape 568×320,
667×375, 932×430, 1024×768. Each page is checked for no horizontal scroll, no cut-off or
overlapping controls, text of at least 11 px, and reachable navigation.

**Known limitations**

- **MongoDB:** automated database tests used an in-memory stand-in that emulates the unique,
  partial and TTL indexes. The real-server suite (`tests_integration`) is included; version 1
  was run by the owner on Windows with a real MongoDB, but this version's suite was not run
  against a real server here.
- **Devices:** layouts were tested in Chromium device emulation, not on physical phones or
  Safari. The camera was tested with a simulated camera.
- **Spoofing:** without anti-spoofing, a printed photo or a screen can pass face matching
  (section 11). Group mode identifies faces; it is not liveness detection.
- **Group mode:** tested with the real model on photos composed from public sample images, not
  with several real people in front of a physical webcam. Accuracy falls with distance, angle
  and poor light; the defaults are not calibrated for your workforce (run
  `scripts\calibrate_faces.py`). Face boxes appear on the captured photo, not on the live video.
  Concurrency of group punches was tested against the in-memory database stand-in; the
  real-server tests are included but were not run here.
- **Policy history:** reports use the current attendance policy for every past date. Changing
  working days or hours later changes how past days are counted. Employees reactivated after a
  deactivation are counted as expected for the gap.
- **Scale:** rate limits and the last-administrator guard are per backend process. Dashboard and
  report figures are computed in the backend from the period's records, suited to organisations
  of up to a few thousand employees.
- **Deployment:** Docker images were not built here and nothing was deployed publicly.
- **Development tooling** (Vitest 2, Tailwind 3 build tools) has 13 advisories whose fixes
  need major upgrades. They affect local test and build tools only, not the shipped app.

---

## 15. Security and privacy

No legal compliance assessment has been done. Before real use, review the system against
India's Digital Personal Data Protection Act, 2023 and the Aadhaar Act with someone qualified.

- **Passwords:** bcrypt, cost 12. Never stored or logged in plain text.
- **Sessions:** 15-minute signed access tokens kept only in memory (never in web storage), sent
  in the `Authorization` header. A rotating refresh token in an `HttpOnly`, `SameSite=Strict`
  cookie limited to `/api/auth`, `Secure` in production; only its SHA-256 hash is stored.
  Reusing an old refresh token revokes the whole sign-in. Refresh and logout also require an
  `X-Requested-With` header (CSRF protection).
- **Authorisation:** enforced on every API route; employees can reach only their own data.
- **Rate limits:** sign-in, refresh, password change and punches.
- **Aadhaar:** optional; only an HMAC-SHA256 hash and the last 4 digits are stored; never
  returned in full, logged, put in URLs or browser storage.
- **Face data:** embeddings in their own collection, never returned by any API. Photos are
  re-encoded (strips EXIF/GPS), named by database ID only, and served only to administrators and
  to the employee they belong to. The photo check returns no biometric data.
- **Erasure:** **Employees → employee → Remove face data** deletes the face data and photo;
  attendance history stays.
- **Group photos:** the server decides who is in the photo; the browser cannot send an
  employee ID, score or status. Unregistered people are never stored. Group photos are not
  saved; responses never include embeddings or match distances.
- **Retry records:** for safe retries the server keeps each punch response (employee codes,
  names, times; no photo) for `IDEMPOTENCY_RETENTION_HOURS` (default 24), then MongoDB
  deletes it automatically.
- **Audit log:** administrative changes (employees, faces, accounts, corrections, policy,
  password changes, camera punches with employee codes) are recorded without passwords, Aadhaar
  numbers or images.
- **Retention:** decide how long you keep photos, face data and attendance, and remove face data
  when an employee leaves.
- **Errors and logs:** no stack traces, secrets, URIs, tokens or images in responses or logs.
- **Web hardening:** strict CORS allowlist, `nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy` (camera only), `Cache-Control: no-store`
  on API responses, and a Content-Security-Policy when the backend serves the app.
