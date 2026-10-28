export type Role = "admin" | "user";
export type EmployeeStatus = "active" | "inactive";
export type SessionStatus = "open" | "completed" | "incomplete";
export type PunchAction = "punch_in" | "punch_out";

export interface EmployeeRef {
  id: string;
  emp_code: string;
  name: string;
  status: EmployeeStatus;
}

export interface User {
  id: string;
  username: string;
  full_name: string;
  email: string | null;
  role: Role;
  is_active: boolean;
  employee: EmployeeRef | null;
  created_at: string;
  last_login_at: string | null;
}

export interface Employee {
  id: string;
  emp_code: string;
  name: string;
  status: EmployeeStatus;
  aadhaar_masked: string | null;
  has_photo: boolean;
  has_face: boolean;
  face_registered_at: string | null;
  account: { id: string; username: string; is_active: boolean } | null;
  created_at: string;
  updated_at: string;
  deactivated_at: string | null;
}

export interface Verification {
  model: string;
  metric: string;
  distance: number;
  threshold: number;
  verified: boolean;
  liveness_checked: boolean;
  at: string;
}

export interface Correction {
  by_name: string;
  at: string;
  note: string;
  previous_status: SessionStatus;
}

export interface Attendance {
  id: string;
  employee_id: string;
  emp_code: string;
  employee_name: string;
  punch_date: string;
  status: SessionStatus;
  punch_in_at: string;
  punch_out_at: string | null;
  duration_minutes: number | null;
  /** null: lateness not tracked; 0: on time */
  late_minutes: number | null;
  punch_in_verification: Verification | null;
  punch_out_verification: Verification | null;
  correction: Correction | null;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface TokenResponse {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  user: User;
}

export type DayState = "not_started" | "on_shift" | "completed" | "incomplete";

export interface DayStatus {
  employee: Employee;
  date: string;
  state: DayState;
  next_action: PunchAction | null;
  message: string;
  open_session: Attendance | null;
  today_session: Attendance | null;
  working_day: boolean;
  holiday_name: string | null;
  work_start: string | null;
  work_end: string | null;
}

export interface PunchResult {
  action: PunchAction;
  attendance: Attendance;
  message: string;
}

export interface MonthSummary {
  month: string;
  working_days: number;
  present_days: number;
  absent_days: number;
  incomplete_days: number;
  late_days: number | null;
  total_minutes: number;
  average_minutes: number | null;
}

export interface TrendDay {
  date: string;
  expected: number;
  present: number;
  late: number | null;
  rate: number | null;
  working_day: boolean;
}

export interface ActivityItem {
  attendance_id: string;
  employee_id: string;
  emp_code: string;
  employee_name: string;
  event: "punch_in" | "punch_out" | "incomplete" | "corrected";
  at: string;
}

export interface DashboardSummary {
  timezone: string;
  today: string;
  date: string;
  day_state: "in_progress" | "ended" | "non_working" | "holiday";
  holiday_name: string | null;
  total_employees: number;
  active_employees: number;
  inactive_employees: number;
  active_with_face: number;
  expected: number;
  present: number;
  checked_in_now: number | null;
  completed: number;
  incomplete: number;
  not_yet_in: number | null;
  absent: number | null;
  late: number | null;
  attendance_rate: number | null;
  late_tracking: boolean;
  trend: TrendDay[];
  recent_activity: ActivityItem[];
}

export interface Holiday {
  date: string;
  name: string;
}

export interface AttendancePolicy {
  work_start: string | null;
  work_end: string | null;
  grace_minutes: number;
  working_days: number[];
  holidays: Holiday[];
  max_session_hours: number;
  updated_at?: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  actor_name: string;
  action: string;
  summary: string;
  target_type: string | null;
  target_id: string | null;
}

export interface MonthlyReportRow {
  employee_id: string;
  emp_code: string;
  name: string;
  status: EmployeeStatus;
  working_days: number;
  present_days: number;
  absent_days: number;
  incomplete_days: number;
  late_days: number | null;
  total_minutes: number;
  average_minutes: number | null;
  attendance_rate: number | null;
}

export interface MonthlyReport extends Paged<MonthlyReportRow> {
  month: string;
  through: string;
  late_tracking: boolean;
  totals: MonthlyReportRow;
}

export interface FaceCheck {
  ok: boolean;
  message: string;
  warnings: string[];
  width: number;
  height: number;
}

// ---------------------------------------------------------------- camera capture (one or many faces)

export type CaptureMode = "single" | "multi";
export type FaceIssue = "low_confidence" | "too_small" | "at_edge" | "invalid";
export type CaptureFaceStatus =
  | "verified_and_recorded"
  | "already_checked_in"
  | "already_completed"
  | "not_checked_in"
  | "unrecognized"
  | "ambiguous"
  | "poor_face_quality"
  | "inactive_employee"
  | "verification_failed"
  | "processing_failed";

/** Pixel box in the processed photo (image_width x image_height), not mirrored. */
export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectedFace {
  face_index: number;
  bounding_box: FaceBox;
  usable: boolean;
  issue: FaceIssue | null;
  message: string;
}

export interface DetectResult {
  request_id: string;
  image_width: number;
  image_height: number;
  faces_detected: number;
  usable_faces: number;
  max_faces: number;
  faces: DetectedFace[];
}

export interface CaptureFaceResult {
  face_index: number;
  bounding_box: FaceBox;
  status: CaptureFaceStatus;
  employee_id: string | null;
  emp_code: string | null;
  employee_name: string | null;
  attendance_action: PunchAction;
  attendance_status: SessionStatus | null;
  attendance_id: string | null;
  recorded_at: string | null;
  message: string;
}

export interface CaptureSummary {
  recorded: number;
  already_done: number;
  not_checked_in: number;
  unrecognized: number;
  ambiguous: number;
  poor_quality: number;
  inactive: number;
  failed: number;
}

export interface CaptureResult {
  request_id: string;
  mode: CaptureMode;
  action: PunchAction;
  status: "completed" | "partial" | "none_recorded";
  image_width: number;
  image_height: number;
  faces_detected: number;
  faces_processed: number;
  results: CaptureFaceResult[];
  summary: CaptureSummary;
  warnings: string[];
}
