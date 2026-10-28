# Audit report

Passes 1–3 repaired the application in place; pass 4 (version 2) and pass 5 (group
attendance) extended it. Nothing was
rebuilt from scratch. Each item names how it was checked: tests, a real browser, the real
face model, a direct server check, or (where noted) code review only.

Status key: **FIXED** — changed and verified · **BLOCKED** — needs an external service,
device or credential not available here · **OPEN** — not resolved.

## Pass 5: multi-face detection and group attendance

Added to the existing application without changing its architecture, design system or data.
New collection `idempotency_keys` (TTL); no existing collection or index changed. Before any
change the pass-4 suites were green (111 backend, 39 frontend); the attendance service was then
split into `check_transition` / `commit_punch` and the existing attendance tests re-run before
anything new was built on it.

### What changed and how it was verified

| # | Area | Change | Verified by | Status |
|---|---|---|---|---|
| 1 | Camera modes | Punch station: accessible "One person" / "Group" selector (radio group, arrow keys, `?mode=group`). One person = existing 1:1 flow; Group = identify everyone in one photo. Self-service stays 1:1 | `group.test.tsx` (mode switch by mouse and keyboard, deep link); Playwright workflow; responsive suite at 10 viewports for the group page | FIXED |
| 2 | Detection | One DeepFace pass per photo for all faces (embeddings capped at max + 1); duplicate detections merged; left-to-right numbering; quality flags (confidence, size, edge, invalid); preview endpoint with boxes only | `test_face_matching.py` (prepare/adapter tests with a mocked DeepFace), `test_group_attendance.py` 1–10; real DeepFace: `tests_integration/test_real_face_pipeline.py` | FIXED |
| 3 | Identification | 1:N against compatible templates; threshold **and** ambiguity margin; one employee per photo with no reassignment to second-best; incompatible/damaged templates skipped with a warning; deterministic tie-breaking | `test_face_matching.py` (known distances), `test_group_attendance.py` 11–18 | FIXED |
| 4 | Attendance | Each identified employee punched independently with the existing constraint-guarded writes; rule refusals become per-face statuses; a database error affects only that face; partial success reported; inactive never punched | `test_group_attendance.py` 19–32 and the registered/unregistered scenarios | FIXED |
| 5 | Idempotency | `Idempotency-Key` on all three punch endpoints, scoped to account + endpoint; replay of the exact stored response; key reuse with another payload refused; in-progress and stale takeover; release on failure; TTL retention | Tests 28, 29, 37, key-format/scope test, single-punch endpoints test; integration test (real MongoDB, written; dry-run here) | FIXED |
| 6 | Frontend | `GroupPunchFlow`: action selector, face preview with labelled boxes (`FaceOverlay`, contain-fit geometry, ResizeObserver, mirroring support), per-face results with linked highlighting, summary banner, safe **Try again** with the same request ID, stale-answer protection, camera released on unmount | `group.test.tsx` (16 tests); Playwright with real faces in dev and production builds; screenshots at 1366 and 375 px | FIXED |
| 7 | Calibration | `scripts/calibrate_faces.py`: same-person / different-person distance ranges, closest look-alike pair, errors at the current settings; conservative advice (never suggests loosening when the current threshold already works) | Run on public sample photos (below) | FIXED |
| 8 | Audit | `attendance.capture` entry with employee codes and face count only; failure to write it never reports committed punches as failed | `test_audit_entry_for_capture`, `test_failure_to_store_idempotent_response_still_reports_committed_punch` | FIXED |

### Required scenario: registered and unregistered faces in the same frame

`test_registered_and_unregistered_faces_in_same_frame` runs four times: registered person on the
left and on the right, and the fake detector reporting faces left-to-right and right-to-left.
Each run asserts: both faces returned separately with distinct boxes; Face A recorded exactly
once with the right identity; Face B `unrecognized` with no identity; no attendance, employee or
face record for B; status `partial` with the matching summary; the same request (same key)
replays the identical response without a second record; and a *new* request reports A as
`already_checked_in`. Scenarios 2–5 of that requirement have their own tests (already checked
in, punch-out, three registered + one unregistered, weak and between-two-employees matches).
With the real model (public sample photos, sandbox only): a 4-face photo (3 enrolled, 1 not)
recorded the 3 and reported the 4th as not recognised; repeating it recorded nothing new.

### Backend scenarios 1–38 → tests

| Scenarios | Tests (`backend/tests/test_group_attendance.py` unless noted) |
|---|---|
| 1 no face · 2–4 one/two/three+ faces · 5 edge · 6 unreadable · 7 oversized · 8 too many · 9 low quality · 10 detector exception | `test_no_face_in_frame`, `test_detect_preview_boxes_left_to_right` (1, 2, 3, 5 faces), `test_face_at_image_edge_is_not_processed`, `test_invalid_or_unreadable_image` (3 cases), `test_oversized_upload`, `test_too_many_faces`, `test_low_quality_faces_are_not_identified`, `test_detector_exception_records_nothing_and_releases_key`; adapter tests in `test_face_matching.py` |
| 11 match · 12 no match · 13 similar employees · 14 outside threshold · 15 competing faces · 16 inactive · 17 no enrolment · 18 invalid template | `test_one_face_matches_one_employee`, `test_one_face_matches_no_employee`, `test_similar_employees_are_ambiguous`, `test_face_outside_threshold_is_unrecognized`, `test_two_faces_competing_for_one_employee`, `test_clear_winner_keeps_identity_other_face_is_not_reassigned`, `test_inactive_employee_in_frame`, `test_employee_without_face_enrollment`, `test_invalid_or_incompatible_template_never_matches` (4 cases) |
| 19/20 single in/out · 21 single rejects many · 22 independent · 23 no rollback · 24 unrecognised doesn't block · 25–27 duplicates · 28/29 idempotency · 30 inactive · 31 unauthorised · 32 DB failure | `test_single_mode_punch_in_and_out`, `test_single_mode_rejects_multiple_faces`, `test_group_processes_employees_independently`, `test_success_not_rolled_back_when_another_is_already_checked_in`, mixed-frame tests, `test_duplicate_punch_in_rejected`, `test_punch_out_without_open_session`, `test_duplicate_punch_out_rejected`, `test_same_idempotency_key_replays_without_duplicates`, `test_idempotency_key_reuse_with_different_payload`, `test_single_punch_endpoints_are_idempotent`, `test_inactive_employee_in_frame`, `test_unauthorized_requests_cannot_capture`, `test_database_failure_for_one_employee_is_isolated`, `test_database_failure_before_matching_is_not_a_success` |
| 33 parallel punch-ins · 34 parallel punch-outs · 35 several employees concurrently · 36 duplicate identities · 37 retry after timeout · 38 index / conditional-update conflicts | `test_simultaneous_punch_ins_one_transition`, `test_simultaneous_punch_outs_one_closure`, `test_concurrent_frames_with_different_employees`, `test_two_faces_competing_for_one_employee`, `test_same_idempotency_key_replays_without_duplicates`, `test_retry_while_first_request_in_progress`, `test_unique_index_conflict_is_reported_gracefully`, `test_conditional_close_conflict_is_reported_gracefully`; real-server versions in `tests_integration/test_mongo_integration.py` (`test_concurrent_group_captures_through_api`, `test_group_capture_idempotent_replay_persists`, `test_idempotency_ttl_index`) |

Concurrency tests in `tests/` use threads against the in-memory stand-in and prove the
application logic only. MongoDB's own guarantees need the real-server suite, which was written
but **could not be run here** (no MongoDB server available; dry run against the stand-in only).

### Frontend scenarios 39–48 → tests

| Scenario | Test |
|---|---|
| 39 mode selector | `group.test.tsx` "switches between one-person and group mode", "opens in group mode from the link"; Playwright "group camera mode" |
| 40 single-person multiple-face warning | `group.test.tsx` "explains that only one person may be in the photo" |
| 41 separate boxes | FaceOverlay test; Playwright real-face test counts boxes |
| 42 aligned on resize / mirroring | geometry tests; FaceOverlay resize and mirror tests |
| 43 result against its detection | "shows each face's result against its own face number", hover highlight assertion |
| 44 partial success | summary banner tests (partial, nothing recorded, nothing new) |
| 45 loading and retry | "previews the faces… (loading state)", "retries a failed request with the same request ID…", new ID for new photo/action |
| 46 camera stopped on unmount | "stops the camera when the flow is closed", CameraCapture cleanup test |
| 47 no misleading success | "server errors never produce success indicators", "request-level refusals say that nothing was recorded", stale-photo test |
| 48 narrow screens | Playwright responsive suite: `punch-station-group` at 10 viewports incl. 320×568; real-face screenshots at 375 px |

### Bugs found during this pass and fixed

- A replayed response differed from the original (timestamps serialised differently). Stored
  responses are now serialised through the endpoint's response model. Found by the replay test.
- Punch-outs for people with nothing open were counted as "already done". The summary now has a
  separate `not_checked_in` count. Found in the real-face screenshot review.
- After a network or server error the group screen said "Nothing was recorded", which may be
  false if the server committed before the connection dropped. It now says the outcome is
  unknown and that **Try again** (same request ID) is safe and shows the result.
- A repeat photo of people already punched in showed a red error banner; it is now a neutral
  "Nothing new was recorded" warning.
- DeepFace would compute an embedding for every face in a crowd photo before the limit was
  checked. Embeddings are now capped at the maximum + 1.
- Test fixture: the fake face engine's colour "embeddings" were too crowded to model four or
  more distinct people; it now uses the colour's hue direction. Existing tests are unchanged
  and still pass.

### Calibration run (public sample photos, sandbox only)

4 people × 2 photos: same person 0.070–0.244, different people 0.670–1.304 (cosine,
Facenet512). The default threshold 0.30 misclassified none; the smallest gap between a person's
own photos and the nearest other person was 0.594, far above the 0.05 margin. This is a tiny
public sample; calibrate on your own employees.

### Results of the final run

| Check | Result |
|---|---|
| Backend tests (`pytest`) | **200 passed** (111 existing + 59 group + 30 matching) |
| Ruff (backend, scripts) | **Clean** |
| Real DeepFace group pipeline (`tests_integration/test_real_face_pipeline.py`, public sample photos) | **3 passed** |
| MongoDB integration suite | Dry run against the stand-in: 12 passed, 5 skipped (2 need a real server, 3 need face samples). **Not run against a real MongoDB here** |
| Frontend unit tests (`vitest`) | **60 passed** (39 existing + 21 new) |
| ESLint, TypeScript (app and browser tests), production build | **Clean** |
| Browser tests, dev server (10 viewports × every page incl. group mode, 13 workflows incl. real-face group punch) | **190 passed** |
| Browser tests, production build (CSP on) | **190 passed** (full suite incl. real-face group punch) |
| Dependency audit | Production dependencies: **0 vulnerabilities**. Development tools: 13 advisories published since pass 4 (Vitest 2 and Tailwind 3 tool chains); fixes need major upgrades (Vitest 5, Tailwind 4); they do not ship in the app |

### Still open or blocked

| Item | Status | What is needed |
|---|---|---|
| Group concurrency and idempotency against a real MongoDB | BLOCKED here | `$env:MONGO_TEST_URI="mongodb://localhost:27017"; python -m pytest tests_integration -v` |
| Live multi-person camera use (several real people in front of a physical webcam) | BLOCKED | Camera and volunteers; the real model was tested only on composed photos of public sample images |
| Threshold and margin for the real workforce | OPEN | `scripts/calibrate_faces.py` on consenting employees' photos |
| Liveness in group mode | Not claimed | Only with `FACE_ANTI_SPOOFING=true` (per-face MiniFASNet), whose attack detection was never tested |
| Face boxes on the live video (before capture) | Not built | Boxes are shown on the captured still; a browser-side detector would be a new dependency |
| Development-tool advisories | OPEN | Upgrade Vitest and Tailwind in a separate change |

## Pass 4: version 2 (premium UI, self-service, sessions, policy, reports)

Built on the existing application. Data from version 1 is kept: no collection was dropped or
renamed, and the new indexes either cover new fields only (`day_key`, `employee_id` on users)
or new collections (`sessions`, `audit_logs`).

### What changed and how it was verified

| # | Area | Change | Verified by | Status |
|---|---|---|---|---|
| 1 | Sessions | 15-minute access tokens kept in memory only; rotating refresh token in an `HttpOnly`, `SameSite=Strict` cookie scoped to `/api/auth` (only a SHA-256 hash stored); reuse detection revokes the whole sign-in; 30 s grace for parallel tabs; CSRF header on refresh/logout; logout ends the session server-side and in other tabs | `tests/test_sessions.py` (8), `auth.test.tsx` (7), browser: reload keeps the session, no token in web storage, refresh refused after sign-out | FIXED |
| 2 | Roles | "User" = employee linked to an employee record (one account per employee, unique index). Employees reach only `/api/me/*`, their own photo and their profile; every administrative route requires the admin role | `tests/test_self_service.py` (9), acceptance scenario 11, browser: employee gets *Page not found* and API 403 | FIXED |
| 3 | Self-service | Employee dashboard (status, today's times, shift dial, month summary, recent history), Mark attendance (camera → server verification → recorded time), My history with filters, Profile with password change | API tests; real-face walk-through: employee punched in and out with the simulated camera, real DeepFace | FIXED |
| 4 | Attendance rules | One session per employee per day (unique `day_key` + pre-check); overnight punch-out within *max session hours*; stale open sessions become `incomplete`; admin correction with note, time checks and audit entry | `test_one_session_per_day`, `test_database_blocks_second_session_same_day`, `test_overnight_session_can_be_closed_next_day`, `test_stale_open_session_becomes_incomplete`, `test_admin_correction_of_missing_punch_out`, simultaneous punch tests | FIXED |
| 5 | Policy | Working days, work hours, grace period, holidays and incomplete-after are edited on Settings and validated; documented definitions of expected, present, late, absent and incomplete; absences only once a working day has ended | `tests/test_policy.py` (10) | FIXED |
| 6 | Dashboard | Date picker; present / checked in now / not yet in or absent / late (or incomplete); attendance rate; 7-day chart (Recharts) from backend data; recent activity; quick actions; face-registration coverage | `test_dashboard_counts_match_records`, policy tests for past days, holidays and non-working days; browser screenshots | FIXED |
| 7 | Reports | Monthly per-employee report (working, present, absent, incomplete, late days, hours, average, rate) with totals and CSV export | `tests/test_reports.py` | FIXED |
| 8 | Employees | Four-step registration wizard with face pre-check (`/employees/face-check`, no data stored), optional account creation and per-step recovery; sorting; face filter; deactivation date recorded; linked account shown | Report tests, wizard walk-through with real DeepFace (single face accepted, two-person photo rejected, duplicate ID caught at step 1) | FIXED |
| 9 | Audit log | Administrative actions recorded without secrets; filterable list on Settings | `test_audit_log_lists_admin_actions_without_secrets` | FIXED |
| 10 | Face engine | Bounded wait for the single processing slot (`FACE_BUSY` / `FACE_ENGINE_LOADING` instead of hanging) | Code review; existing engine tests | FIXED |
| 11 | Rate limits | Refresh, punches (per account) and password changes, in addition to sign-in | Unit test of the limiter; settings | FIXED |
| 12 | Design | Dark glass design system (tokens, `.glass`, `.glass-strong`, `.field`, fallbacks for no `backdrop-filter` and reduced transparency, lighter blur on touch devices), Radix-based components, React Hook Form + Zod, collapsible sidebar, breadcrumbs, admin drawer, employee bottom navigation; text contrast measured against WCAG AA on the lightest glass surface | Contrast calculation; browser suite at 10 viewports; screenshot review | FIXED |
| 13 | Bundle | Pages load on demand; the chart library loads only with the administrator dashboard (main bundle 486 kB instead of 1 MB) | Production build output | FIXED |
| 14 | Windows | `scripts\setup-backend.bat` (idempotent setup) and `start-all.bat` (both servers + browser); `start-frontend.bat` installs new packages automatically | Scripts reviewed; CRLF line endings; not executed on Windows here | FIXED (Windows run BLOCKED here) |

### Bugs found during testing and fixed

- The punch-station result list was drawn **under** the next glass panel (each glass surface
  creates a stacking context), so employees could not be selected. Found by the walk-through;
  fixed by raising the picker panel.
- The ambient light behind the glass was hidden by the body background (paint order of
  negative z-index layers). Fixed by leaving the body transparent.
- After signing out and signing in as a different role, the app stayed on the previous URL
  (an administrator page shows *Page not found* to an employee). Sign-out now returns to the
  home page.
- Saving a user with an unchanged employee link signed that person out. The backend now
  treats an unchanged link as no change, and the form sends only changed fields.
- The punch response returned microsecond timestamps while MongoDB stores milliseconds, so
  the same punch showed two different times. All server times now use millisecond precision.
- On 320 px phones the dashboard chart labels overlapped and time tiles truncated; fixed with
  narrow-screen labels and compact tiles.

### Results of the final run

| Check | Result |
|---|---|
| Backend tests (`pytest`, incl. the brief's acceptance scenarios) | **111 passed** |
| Backend MongoDB integration suite | Dry run against the in-memory stand-in: 9 passed, 2 skipped (need a real server). **Not run against a real MongoDB here** |
| Frontend unit tests (`vitest`) | **39 passed** |
| ESLint, TypeScript (app and browser tests), Ruff, production build | **Clean** |
| Browser tests (Playwright, Chromium, dev server): every administrator and employee page at 10 screen sizes, dialogs, menus, punch station, plus 11 workflow tests | **178 passed** |
| Same browser tests in production mode (backend serves the built app, CSP on): workflows + phone and laptop layouts | **52 passed** |
| Real-face walk-through (real DeepFace, simulated webcam, production build) | **26 of 26 checks passed**: wizard enrolment, two-person photo rejected, wrong face refused, employee self punch-in/out, one session per day, role isolation, password change, session restore |
| Dependency audit (`npm audit --omit=dev`) | **0 vulnerabilities** in production dependencies |

Viewports: 320×568, 375×667, 430×932, 768×1024, 1366×768, 1920×1080, and landscape 568×320,
667×375, 932×430, 1024×768. Each page is checked for no horizontal scroll, no cut-off or
overlapping controls, text of at least 11 px, and reachable navigation.

### Still open or blocked

| Item | Status | What is needed |
|---|---|---|
| Integration suite against a real MongoDB for version 2 | BLOCKED here | `$env:MONGO_TEST_URI="mongodb://localhost:27017"; python -m pytest tests_integration -v` on the owner's PC |
| Physical phones, Safari, real camera prompts, LAN HTTPS flow | BLOCKED | Devices (README section 8) |
| Anti-spoofing against real attacks | BLOCKED | Attack samples |
| Docker build and public deployment | BLOCKED | Server, registry access, domain |
| Policy history (reports use the current policy for past dates) | OPEN (documented) | Versioned policy records, if needed |
| Multi-process rate limiting | OPEN (by design) | Shared store such as Redis |

## Pass 2 — repair, responsive design and interactivity audit

### Issues found and fixed

| # | Area | Problem (root cause) | Fix | Verified by | Status |
|---|---|---|---|---|---|
| 1 | Database recovery | Indexes were created only at startup. If MongoDB was down then and came back later, the app ran **without its unique indexes**, silently losing duplicate-attendance protection. | Indexes are ensured on the first request that reaches MongoDB. If they cannot be built, requests are refused (`DB_SETUP_INCOMPLETE`) instead of running unprotected. | `test_indexes_created_once_database_becomes_reachable`, `test_requests_refused_when_unique_indexes_cannot_be_built` | FIXED |
| 2 | Database errors | Only server-selection timeouts returned 503; a dropped connection mid-request returned a generic 500. | All `ConnectionFailure` errors → 503 `DB_UNAVAILABLE`, no URI in the message. | `test_dropped_connection_mid_request_is_503` | FIXED |
| 3 | Secrets | The `.env.example` placeholder JWT secret is ≥ 32 characters, so a copied-but-unedited file **started the server with a publicly known signing key**. | Placeholders rejected; all configuration problems reported together. New `scripts/setup_env.py` generates real secrets. | Unit tests; real uvicorn start with the unedited example (refused); setup script run | FIXED |
| 4 | Sessions | 8-hour default could end sessions mid-shift; expiry was only noticed on the next failed request. | Default `ACCESS_TOKEN_MINUTES=1440` (24 h), validated 5–10080; the browser signs out at the exact expiry with a message. Revocation unchanged. | Token lifetime test, forged/unsigned token tests, expired-token test, `tokenExpiry` unit tests | FIXED |
| 5 | Session restore | **Refreshing the page while the session check was in flight, or any network/server blip during it, deleted the stored token** and logged the user out. Found by the browser tests. | Only a 401 ends the session; other failures keep it and show "Cannot reach the server" with *Try again*. | 3 unit tests in `auth.test.tsx`; browser test "refresh keeps session" | FIXED |
| 6 | Timezones | CSV and docs had to agree with the configured zone; daylight-saving behaviour was untested. | CSV uses `APP_TIMEZONE` with offset per timestamp (zoneinfo); invalid zones rejected at startup; records page states the zone. | DST tests across New York transitions (−04:00/−05:00), business-date test, browser CSV header check | FIXED |
| 7 | Face errors | A face-model **download failure was reported to users as "No face was detected"** (DeepFace uses the same exception type). Found by running the real anti-spoofing model. | Only DeepFace's "could not be detected" error maps to `NO_FACE`; others → `FACE_ENGINE_ERROR` / `ANTI_SPOOFING_ERROR` with the cause logged. | `test_model_download_failure_is_not_reported_as_no_face`; real-model run | FIXED |
| 8 | Anti-spoofing | No liveness / presentation-attack check. | Optional `FACE_ANTI_SPOOFING` using DeepFace MiniFASNet, run as a separate explicit step; fails closed if PyTorch is missing; `liveness_checked` recorded on each verification. | Logic tests with the real engine class; real model run on 21 genuine photos (18 real, 3 false rejects) | FIXED (feature) — attack-detection effectiveness BLOCKED (no genuine spoof samples) |
| 9 | Privacy | No way to erase a person's biometric data. | `DELETE /api/employees/{id}/face` (admin) + **Remove face data** button with confirmation; attendance kept; action logged with IDs only. | API test (403 for users, template + photo deleted, punches blocked); UI wired and typechecked | FIXED |
| 10 | Uploads | Concurrent photo uploads for one employee shared a temp file name and could corrupt each other. | Unique temp file per upload, atomic replace, cleanup. | Code review + existing upload tests | FIXED |
| 11 | Upload size | Phone photos (3–12 MB) exceeded the 5 MB limit and were rejected. | Client resizes captures and large uploads to ≤ 1280 px JPEG (EXIF orientation honoured) before upload. | `scaledSize` tests; real-face browser run uploads a 2.3 MB photo | FIXED |
| 12 | Upload race | While a new photo was being resized, **the previous photo stayed selected** and a quick click submitted it. Found by the real-face browser run. | The previous photo is cleared the moment a new file is chosen. | Regression unit test; real-face walk-through 26/26 | FIXED |
| 13 | Camera | No front/rear switching; rear camera was mirrored; camera stayed on in background tabs. | Switch button when > 1 camera; mirror only the front camera; camera released when the tab is hidden; clearer HTTPS message. | Unit tests (denied, insecure, upload); simulated-camera capture in browser | FIXED (physical devices BLOCKED) |
| 14 | Responsive: punch station | On phones, a long employee name **widened the layout to 475 px**, pushing *Upload photo*, *Verify and punch in* and *Change* off screen (single-column CSS grid sized to content). | `grid-cols-1` (minmax(0,1fr)) on all page grids; `min-w-0` on text containers. | Responsive suite (375, 430 px) | FIXED |
| 15 | Responsive: picker | Employee search results ran off the bottom of short screens. | Field scrolls to the top on short screens; list height capped at 45 % of the visible viewport. | Responsive suite (320×568 and landscape) | FIXED |
| 16 | Responsive: sign-in | On landscape phones the sign-in form did not fit; the button needed scrolling. | Short-screen layout (`max-height: 500px`) hides the logo row and subtitle and tightens spacing. | Responsive suite, all 10 viewports | FIXED |
| 17 | Responsive: lists | Tables only scrolled sideways on phones. | Card lists on phones for employees, users, records, dashboard activity and employee history; tables from 768 px. | Responsive suite + screenshots | FIXED |
| 18 | Touch | 32–36 px buttons and 14 px inputs: small touch targets, and iOS Safari zooms into inputs under 16 px. | `coarse:` variant: 40–44 px controls and 16 px input text on touch screens; 56 px punch button. | Touch-height assertions on phone/tablet viewports | FIXED |
| 19 | Mobile menu | Drawer did not close with Esc, did not lock background scrolling or manage focus. | Esc closes, body scroll locked, focus moved in and returned, `role="dialog"`. | Responsive suite (menu test, 6 viewports) | FIXED |
| 20 | Dialogs | Tall dialogs could exceed short screens. | `max-height: 100dvh − margin`, scrolling body, footer always visible, full-width buttons on phones. | Dialog fit + footer-in-viewport checks at all viewports | FIXED |
| 21 | Safe areas | Content could sit under iPhone notches/home indicator. | `viewport-fit=cover` and `env(safe-area-inset-*)` padding on header, main, drawer, toasts, auth pages. | CSS review (emulation has no notch) | FIXED (physical iPhone BLOCKED) |
| 22 | Dashboard | No manual refresh; a failed background refresh **replaced the whole dashboard with an error**. | Refresh button + "Updated hh:mm:ss"; failed refresh keeps the last figures with a notice. | Workflow test (refresh triggers a new request); typecheck caught the state bug | FIXED |
| 23 | Buttons on 320 px | Labels like "Start camera" wrapped onto two lines. | `whitespace-nowrap`; camera buttons stack below 360 px. | Screenshot review + layout checks | FIXED |
| 24 | API URL | Frontend always used `/api` with no production override. | `VITE_API_BASE_URL` (default `/api`), typed and documented. | Production-mode browser run | FIXED |
| 25 | LAN testing | No way to test from a phone; camera blocked on plain HTTP LAN addresses. | `npm run dev:lan` / `start-frontend-lan.bat`: HTTPS (self-signed) on all interfaces; backend stays on 127.0.0.1 behind the proxy. | Server started, HTTPS 200, plain HTTP refused | FIXED (phone itself BLOCKED) |
| 26 | Production | No deployment configuration. | Backend serves the built app (`SERVE_FRONTEND_DIR`, SPA fallback, CSP, traversal-safe); Dockerfile; Compose (private MongoDB, Caddy HTTPS); Caddyfile. | Production-mode browser run (25 passed, no CSP violations), traversal checks, `docker compose config` | FIXED (image build BLOCKED) |
| 27 | Dependencies | Production dependency React Router had high-severity advisories; Vite dev server had path-traversal advisories (relevant now that LAN mode exposes it). | React Router 7.18.4, Vite 6.4.3, Playwright 1.56.1, patched ESLint/typescript-eslint/postcss (all ≥ 2 weeks old). | `npm audit --omit=dev`: 0 vulnerabilities; all suites re-run | FIXED |
| 28 | Tests | No browser tests in the project; no real-MongoDB tests. | Playwright suites (`e2e/`) for 10 viewports and workflows; `tests_integration/` for a real MongoDB. | 95 browser tests passed; integration suite dry-run | FIXED (real-MongoDB run BLOCKED) |

### Security and privacy checklist

| Check | Evidence | Status |
|---|---|---|
| bcrypt cost 12, no plain-text passwords | hash prefix test | FIXED |
| JWT secret strength enforced, placeholders refused | config tests + real start | FIXED |
| Tokens: signature, `alg=none`, expiry, revocation | 5 tests | FIXED |
| Backend role enforcement | 403 tests + browser calls the API directly as an operator | FIXED |
| No password hashes, token versions, Aadhaar hashes or embeddings in responses | response scan test | FIXED |
| Aadhaar never stored in full | stored-document test | FIXED |
| Upload validation and path safety | image tests, traversal tests | FIXED |
| Inactive employees cannot punch in; failed match records nothing | tests + real DeepFace (distance 1.04 rejected) | FIXED |
| Concurrent duplicate punches | 5 simultaneous punch-ins → 1 session; 4 punch-outs → closed once | FIXED (against stand-in; real-server test included) |
| History kept after deactivation / face erasure | tests | FIXED |
| Errors expose no secrets or stack traces | DB-down run, error-handler tests | FIXED |
| Biometric erasure available | API + UI | FIXED |

### Remaining items

| Item | Status | What is needed |
|---|---|---|
| Run `tests_integration` against a real MongoDB | BLOCKED | A MongoDB server: `$env:MONGO_TEST_URI="mongodb://localhost:27017"; python -m pytest tests_integration -v` |
| Physical phones/tablets (Android Chrome, iPhone Safari, iPad), real camera permission prompts, front/rear switching, LAN HTTPS certificate flow | BLOCKED | Devices: follow README §6 |
| Anti-spoofing effectiveness against real attacks | BLOCKED | Genuine attack samples (photos of screens/prints) captured with your cameras |
| Docker image build and a public deployment | BLOCKED | A server with registry access and a domain (README §7) |
| Windows execution of scripts | DONE (owner-confirmed 2026-10-18) | Owner ran README §3–5 on a Windows laptop (Python 3.12.10, Node 24.13.0, local MongoDB service): `setup_env.py`, `init_db.py`, both start scripts, admin setup, face registration and punch all worked. Setup note: pip failed until the PC's broken DNS (`127.0.0.1`) was fixed. |
| Dev-tool advisories (Vitest, Tailwind 3 tooling) | OPEN (accepted) | Fixes require major upgrades (Vitest 4+/5, Tailwind 4); local tooling only, not shipped |
| Multi-process rate limiting | OPEN (by design) | Shared store such as Redis if running several backend processes |

### Commands executed in the final run

| Command | Result |
|---|---|
| `ruff check app tests tests_integration ../scripts` | All checks passed |
| `python -m pytest` (backend) | 77 passed |
| `python -m pytest tests_integration` (no URI) | 9 skipped |
| `MONGO_TEST_URI=mongomock:// python -m pytest tests_integration` | 7 passed, 2 skipped — checks the test code only |
| `npm run lint` / `npm run typecheck` | exit 0 / exit 0 |
| `npm test` | 26 passed |
| `npm run build` | built |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npx playwright test` (dev server, real backend with in-memory DB, real DeepFace) | 95 passed, 0 failed |
| Playwright workflows + phone/laptop layouts against production mode | 25 passed |
| Real-face walk-through (scratch script, public sample photos, simulated webcam) | 26/26 |
| Real anti-spoofing model on 21 genuine photos | 18 real, 3 false rejects |
| `docker compose -f deploy/docker-compose.yml config` | valid |
| Backend started with unedited `.env.example` | refused with explanation |

Public sample photos from DeepFace's own test dataset were used only in scratch scripts
for real-model checks; they are not part of the project. Automated project tests use
synthetic images only.

## Pass 3 — UI enhancement

| Change | Verified by | Status |
|---|---|---|
| Light and dark theme (CSS-variable palette, AA contrast in both, follows the device, toggle remembered per browser, no flash on load, CSP-safe) | Contrast script (all pairs ≥ 4.5:1); 3 unit tests; 12 dark-theme browser tests; screenshots | FIXED |
| Dashboard coverage bar: every active employee in exactly one group (on shift / done today / not in), computed on the backend | 2 backend tests (incl. completed-then-reopened and inactive cases); screenshots | FIXED |
| "Face registered: X of Y active" on the dashboard | backend test | FIXED |
| Punch station: numbered steps reflecting progress; IN/OUT time-card result with verification details | Real-face walk-through 26/26; screenshots | FIXED |
| Sign-in/setup: split layout with live clock on wide screens; theme toggle | Responsive suite (all 10 viewports) | FIXED |
| Initials avatars in employee, user, record and activity lists | Screenshots; layout checks | FIXED |
| **Bug found during the pass:** Tailwind ignores arbitrary `min-[…]` breakpoints once a raw screen (`short:`) exists, so several "side by side from 360/420 px" rules were silently inactive | Explicit breakpoint list with `xs: 360px`; generated CSS checked; screenshots | FIXED |
| Stat labels truncated on 320 px phones | Responsive suite + screenshot | FIXED |

Final run after this pass: backend 78 passed · frontend unit 29 passed · lint/typecheck clean
· build OK · Playwright 107 passed (95 + 12 dark-theme) · real-face walk-through 26/26 ·
production dependencies 0 vulnerabilities.

## Pass 1 — earlier audit (summary)

Fixed and verified in the first audit: OpenCV version conflict that broke face detection;
numpy/Python 3.13 pins; OpenCV detector false "multiple faces" (switched to MTCNN + size
filter); stale punch-station status after face registration; wrong-employee selection in the
picker; phone-width overflow; filter widths; stuck first-run setup claim; misleading
"face engine unavailable" when DeepFace was not installed; face-model warm-up and lock;
face-registration upsert race; index-error vs connection-error messages; CSV timezone;
backend-down message through the proxy; UTC-day dates; nested link/button; ESLint/Ruff;
exact-employee history filter.
