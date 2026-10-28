import { useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Clock3, LogIn, LogOut, RotateCcw, ScanFace, ShieldAlert, XCircle } from "lucide-react";
import { ApiError, newRequestKey } from "../lib/api";
import { formatDuration, formatTime, todayInAppZone } from "../lib/format";
import type { Attendance, PunchAction, PunchResult, SessionStatus } from "../lib/types";
import { cn } from "../lib/utils";
import { CameraCapture } from "./CameraCapture";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export function SessionStatusBadge({ session }: { session: Pick<Attendance, "status" | "punch_date" | "correction"> }) {
  const status: SessionStatus = session.status;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {status === "open" ? (
        <Badge tone="warning" dot>
          {session.punch_date === todayInAppZone() ? "On shift" : "Open overnight"}
        </Badge>
      ) : status === "completed" ? (
        <Badge tone="success" dot>
          Completed
        </Badge>
      ) : (
        <Badge tone="danger" dot>
          Incomplete
        </Badge>
      )}
      {session.correction && <Badge tone="violet">Corrected</Badge>}
    </span>
  );
}

export function LateBadge({ minutes }: { minutes: number | null }) {
  if (minutes === null) return null;
  if (minutes === 0) return <span className="text-xs font-medium text-success">On time</span>;
  return <span className="text-xs font-semibold text-warning">{formatDuration(minutes)} late</span>;
}

type Phase = "capture" | "verifying" | "success" | "failed";

const STEP_LABELS = ["Take a photo", "Verify face", "Recorded"];

function Steps({ phase, hasImage }: { phase: Phase; hasImage: boolean }) {
  const current = phase === "success" ? 3 : phase === "verifying" ? 2 : hasImage ? 2 : 1;
  return (
    <ol className="grid grid-cols-3 gap-2" aria-label="Verification steps">
      {STEP_LABELS.map((label, i) => {
        const n = i + 1;
        const done = n < current || phase === "success";
        const active = n === current && phase !== "success";
        return (
          <li key={label} className="min-w-0" aria-current={active ? "step" : undefined}>
            <div className={cn("h-1 rounded-full", done ? "bg-success" : active ? "bg-gradient-to-r from-accent to-accent-violet" : "bg-white/10")} />
            <p className={cn("mt-1.5 truncate text-xs font-semibold", done ? "text-success" : active ? "text-ink" : "text-subtle")}>
              {label}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/** Scanning line over the captured photo while the server verifies it. */
export function ScanOverlay() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 bg-[#03060f]/30">
      <div className="absolute inset-x-[8%] h-[2px] animate-scan rounded-full bg-gradient-to-r from-transparent via-accent-ink to-transparent shadow-[0_0_18px_4px_rgb(var(--accent)/0.55)]" />
      <div className="absolute inset-[6%] rounded-tile border border-accent-ink/40" />
    </div>
  );
}

export const FAILURE_HINTS: Record<string, string> = {
  FACE_NOT_MATCHED: "Face the camera directly in good light, remove sunglasses or a mask, and try again.",
  NO_FACE: "Make sure the whole face is visible and well lit.",
  MULTIPLE_FACES: "Only the employee should be in the frame.",
  SPOOF_SUSPECTED: "Take the photo of the person directly, not of a printed photo or a screen.",
  FACE_BUSY: "Several photos are being checked. Try again in a few seconds.",
  FACE_ENGINE_LOADING: "The server is still starting up. Try again in a minute.",
  NETWORK: "Check the connection, then try again.",
  REQUEST_IN_PROGRESS: "The first attempt is still being processed. Wait a few seconds, then try again.",
  TOO_MANY_FACES: "Take separate photos of smaller groups.",
  POOR_FACE_QUALITY: "Move closer, face the camera, and make sure the face is fully inside the frame.",
};

/**
 * Capture → verify on the server → show the recorded time. Nothing is recorded unless the
 * server verifies the face; the time shown comes from the server's response.
 */
export function PunchFlow({
  action,
  onSubmit,
  onDone,
  disabled,
}: {
  action: PunchAction;
  /** `requestKey` stays the same for retries of the same photo (send it as Idempotency-Key). */
  onSubmit: (image: Blob, requestKey: string) => Promise<PunchResult>;
  /** Called with the server's response; the parent then shows <PunchSuccess />. */
  onDone: (result: PunchResult) => void;
  disabled?: boolean;
}) {
  const [image, setImage] = useState<Blob | null>(null);
  const [phase, setPhase] = useState<Phase>("capture");
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  // One request ID per photo: retrying the same photo can never punch twice.
  const requestKey = useRef<{ image: Blob; key: string } | null>(null);

  const verb = action === "punch_in" ? "punch in" : "punch out";

  const submit = async () => {
    if (!image) return;
    if (requestKey.current?.image !== image) requestKey.current = { image, key: newRequestKey() };
    setPhase("verifying");
    setFailure(null);
    try {
      const response = await onSubmit(image, requestKey.current.key);
      setPhase("success");
      onDone(response);
    } catch (err) {
      setFailure(err instanceof ApiError ? err : new ApiError(0, "Something went wrong. Try again.", "UNKNOWN"));
      setPhase("failed");
    }
  };

  const restart = () => {
    setImage(null);
    setFailure(null);
    setPhase("capture");
    setCameraKey((k) => k + 1);
  };

  const hint = failure ? FAILURE_HINTS[failure.code] : null;

  return (
    <div className="space-y-4">
      <Steps phase={phase} hasImage={!!image} />
      <CameraCapture
        key={cameraKey}
        onChange={(blob) => {
          setImage(blob);
          if (phase === "failed") {
            setPhase("capture");
            setFailure(null);
          }
        }}
        disabled={phase === "verifying" || disabled}
        overlay={phase === "verifying" ? <ScanOverlay /> : null}
      />

      <div aria-live="polite">
        {phase === "verifying" && (
          <p className="flex items-center gap-2 rounded-control border border-accent/30 bg-accent/10 px-3 py-2.5 text-[13px] text-accent-ink">
            <ScanFace className="size-4 shrink-0" aria-hidden />
            Checking the face against the registered photo…
          </p>
        )}
        {phase === "failed" && failure && (
          <div role="alert" className="rounded-control border border-danger/35 bg-danger/10 px-3.5 py-3">
            <p className="flex items-start gap-2 text-[13.5px] font-semibold text-danger">
              {failure.code === "SPOOF_SUSPECTED" ? (
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              ) : (
                <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              {failure.message}
            </p>
            {hint && <p className="mt-1 pl-6 text-[13px] text-muted">{hint}</p>}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 xs:flex-row">
        <Button
          variant="primary"
          size="lg"
          className="flex-1"
          disabled={!image || phase === "verifying" || disabled}
          loading={phase === "verifying"}
          onClick={() => void submit()}
          icon={action === "punch_in" ? <LogIn aria-hidden /> : <LogOut aria-hidden />}
        >
          {phase === "verifying" ? "Verifying…" : `Verify and ${verb}`}
        </Button>
        {phase === "failed" && (
          <Button size="lg" onClick={restart} icon={<RotateCcw aria-hidden />}>
            Start over
          </Button>
        )}
      </div>
    </div>
  );
}

/** The recorded time, as returned by the server. */
export function PunchSuccess({ result, children }: { result: PunchResult; children?: ReactNode }) {
  const session = result.attendance;
  const at = result.action === "punch_in" ? session.punch_in_at : session.punch_out_at;
  const verification = result.action === "punch_in" ? session.punch_in_verification : session.punch_out_verification;
  return (
    <div className="space-y-5">
      <Steps phase="success" hasImage />
      <div role="status" className="rounded-tile border border-success/30 bg-success/[0.08] px-5 py-7 text-center">
        <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden />
        <p className="mt-3 text-[15px] font-semibold text-ink">{result.action === "punch_in" ? "Punched in" : "Punched out"}</p>
        <p className="mt-1 text-[44px] font-extralight leading-none tracking-tight text-ink">{formatTime(at)}</p>
        <p className="mt-2 text-[13px] text-muted">
          {session.employee_name} ({session.emp_code})
          {result.action === "punch_out" && session.duration_minutes !== null && `, worked ${formatDuration(session.duration_minutes)}`}
        </p>
        {result.action === "punch_in" && session.late_minutes !== null && (
          <p className="mt-1">
            <LateBadge minutes={session.late_minutes} />
          </p>
        )}
        {verification && (
          <p className="mt-3 text-xs text-subtle">
            Face verified: distance {verification.distance.toFixed(2)}, limit {verification.threshold.toFixed(2)}
            {verification.liveness_checked ? ", liveness checked" : ""}
          </p>
        )}
      </div>
      {children && <div className="flex flex-col gap-2 xs:flex-row xs:justify-center">{children}</div>}
    </div>
  );
}

/**
 * Shift dial: a ring that fills as the shift progresses, with the live time inside.
 * The scheduled length comes from the configured work hours (8 h when none are set).
 */
export function ShiftDial({
  now,
  punchInAt,
  punchOutAt,
  scheduledMinutes,
  size = 220,
  children,
}: {
  now: Date;
  punchInAt: string | null;
  punchOutAt: string | null;
  scheduledMinutes: number;
  size?: number;
  children: ReactNode;
}) {
  const stroke = 10;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  let fraction = 0;
  if (punchInAt) {
    const end = punchOutAt ? new Date(punchOutAt) : now;
    const elapsed = (end.getTime() - new Date(punchInAt).getTime()) / 60000;
    fraction = Math.min(Math.max(elapsed / scheduledMinutes, 0), 1);
  }
  return (
    <div className="relative mx-auto shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id="dial-gradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#638cff" />
            <stop offset="1" stopColor={punchOutAt ? "#36d399" : "#9270ff"} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgb(255 255 255 / 0.08)" strokeWidth={stroke} />
        {/* Hour ticks */}
        {Array.from({ length: 12 }).map((_, i) => {
          const angle = (i / 12) * 2 * Math.PI;
          const inner = radius - stroke - 4;
          const outer = radius - stroke + 1;
          return (
            <line
              key={i}
              x1={size / 2 + inner * Math.cos(angle)}
              y1={size / 2 + inner * Math.sin(angle)}
              x2={size / 2 + outer * Math.cos(angle)}
              y2={size / 2 + outer * Math.sin(angle)}
              stroke="rgb(255 255 255 / 0.18)"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          );
        })}
        {fraction > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="url(#dial-gradient)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${fraction * circumference} ${circumference}`}
            className="transition-[stroke-dasharray] duration-700"
            style={{ filter: "drop-shadow(0 0 8px rgb(99 140 255 / 0.45))" }}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function TimeTile({ label, value, sub, icon, compact }: { label: string; value: string; sub?: ReactNode; icon?: ReactNode; compact?: boolean }) {
  return (
    <div className={cn("min-w-0 rounded-tile bg-white/[0.045] ring-1 ring-inset ring-white/[0.08]", compact ? "px-3 py-2.5 sm:px-4 sm:py-3" : "px-4 py-3")}>
      <p className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-subtle [&_svg]:size-3.5 [&_svg]:shrink-0">
        {icon ?? <Clock3 aria-hidden />}
        <span className="truncate">{label}</span>
      </p>
      <p className={cn("mt-1 truncate font-semibold tracking-tight text-ink", compact ? "text-[15px] xs:text-base sm:text-xl" : "text-xl")}>{value}</p>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}
