import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, CircleAlert, Info, LogIn, LogOut, RotateCcw, ScanFace, Users, XCircle } from "lucide-react";
import { ApiError, apiUpload, idempotencyHeader, newRequestKey } from "../lib/api";
import { containRect, placeBox, type Rect } from "../lib/faceGeometry";
import { formatTime } from "../lib/format";
import type { CaptureFaceResult, CaptureFaceStatus, CaptureResult, DetectResult, FaceBox, PunchAction } from "../lib/types";
import { cn } from "../lib/utils";
import { CameraCapture } from "./CameraCapture";
import { FAILURE_HINTS, ScanOverlay } from "./attendance";
import { Badge, type Tone } from "./ui/badge";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

// ---------------------------------------------------------------- face boxes over the photo

export interface OverlayFace {
  face_index: number;
  bounding_box: FaceBox;
  tone: Tone;
  /** Accessible description, e.g. "Face 2: not recognised". */
  description: string;
}

const BOX_TONES: Record<Tone, string> = {
  success: "border-success shadow-[0_0_0_1px_rgb(0_0_0/0.35)]",
  warning: "border-warning shadow-[0_0_0_1px_rgb(0_0_0/0.35)]",
  danger: "border-danger shadow-[0_0_0_1px_rgb(0_0_0/0.35)]",
  accent: "border-accent-ink shadow-[0_0_0_1px_rgb(0_0_0/0.35)]",
  violet: "border-accent-violet",
  neutral: "border-white/70",
};
const LABEL_TONES: Record<Tone, string> = {
  success: "bg-success text-[#03140b]",
  warning: "bg-warning text-[#1c1300]",
  danger: "bg-danger text-white",
  accent: "bg-accent-ink text-[#031022]",
  violet: "bg-accent-violet text-white",
  neutral: "bg-white/85 text-[#03060f]",
};

/**
 * Boxes labelled "Face 1", "Face 2", ... drawn over a photo shown with object-fit: contain.
 * Positions are recomputed whenever the frame is resized, from the processed image size the
 * server reports, so they stay on the faces at any screen size.
 */
export function FaceOverlay({
  imageWidth,
  imageHeight,
  faces,
  mirrored = false,
  activeIndex,
  onActivate,
}: {
  imageWidth: number;
  imageHeight: number;
  faces: OverlayFace[];
  mirrored?: boolean;
  activeIndex?: number | null;
  onActivate?: (index: number | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const frame: Rect = containRect(size.width, size.height, imageWidth, imageHeight);
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0" data-testid="face-overlay">
      {frame.width > 0 &&
        faces.map((face) => {
          const r = placeBox(face.bounding_box, imageWidth, imageHeight, frame, mirrored);
          const active = activeIndex === face.face_index;
          return (
            <div
              key={face.face_index}
              role="img"
              aria-label={face.description}
              data-face-index={face.face_index}
              onMouseEnter={() => onActivate?.(face.face_index)}
              onMouseLeave={() => onActivate?.(null)}
              className={cn(
                "pointer-events-auto absolute rounded-md border-2 transition-[box-shadow,opacity]",
                BOX_TONES[face.tone],
                activeIndex != null && !active && "opacity-50",
                active && "ring-2 ring-white/80 ring-offset-0",
              )}
              style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
            >
              <span
                className={cn(
                  "absolute left-[-2px] whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-bold leading-none",
                  LABEL_TONES[face.tone],
                  r.y > 20 ? "-top-[21px]" : "top-full mt-0.5",
                )}
              >
                Face {face.face_index}
              </span>
            </div>
          );
        })}
    </div>
  );
}

// ---------------------------------------------------------------- per-face status presentation

export function statusMeta(status: CaptureFaceStatus, action: PunchAction): { label: string; tone: Tone } {
  switch (status) {
    case "verified_and_recorded":
      return { label: action === "punch_in" ? "Punched in" : "Punched out", tone: "success" };
    case "already_checked_in":
      return { label: "Already punched in", tone: "warning" };
    case "already_completed":
      return { label: "Done for today", tone: "warning" };
    case "not_checked_in":
      return { label: "Not punched in", tone: "warning" };
    case "unrecognized":
      return { label: "Not recognised", tone: "danger" };
    case "ambiguous":
      return { label: "Unsure match", tone: "danger" };
    case "poor_face_quality":
      return { label: "Face unclear", tone: "warning" };
    case "inactive_employee":
      return { label: "Inactive employee", tone: "neutral" };
    case "verification_failed":
      return { label: "Liveness check failed", tone: "danger" };
    case "processing_failed":
      return { label: "Not saved", tone: "danger" };
  }
}

export function CaptureSummaryBanner({ result }: { result: CaptureResult }) {
  const total = result.results.length;
  const recorded = result.summary.recorded;
  const verb = result.action === "punch_in" ? "Punch-in" : "Punch-out";
  const s = result.summary;
  // Nothing new, but every face was a known employee whose state already allowed no punch.
  const nothingNew = result.status === "none_recorded" && s.already_done + s.not_checked_in === total;
  const tone = result.status === "completed" ? "success" : result.status === "partial" || nothingNew ? "warning" : "danger";
  const Icon = result.status === "completed" ? CheckCircle2 : result.status === "partial" || nothingNew ? CircleAlert : XCircle;
  const title =
    result.status === "completed"
      ? `${verb} recorded for ${recorded === 1 ? "the employee" : `all ${recorded} employees`}`
      : result.status === "partial"
        ? `${verb} recorded for ${recorded} of ${total} faces`
        : nothingNew
          ? "Nothing new was recorded"
          : "Nothing was recorded";
  const parts = [
    result.summary.already_done && `${result.summary.already_done} already done`,
    result.summary.not_checked_in && `${result.summary.not_checked_in} not punched in`,
    result.summary.unrecognized && `${result.summary.unrecognized} not recognised`,
    result.summary.ambiguous && `${result.summary.ambiguous} unsure`,
    result.summary.poor_quality && `${result.summary.poor_quality} unclear`,
    result.summary.inactive && `${result.summary.inactive} inactive`,
    result.summary.failed && `${result.summary.failed} failed`,
  ].filter(Boolean);
  return (
    <div
      role="status"
      data-status={result.status}
      className={cn(
        "flex items-start gap-3 rounded-tile border px-4 py-3",
        tone === "success" && "border-success/30 bg-success/[0.08]",
        tone === "warning" && "border-warning/30 bg-warning/[0.08]",
        tone === "danger" && "border-danger/30 bg-danger/[0.08]",
      )}
    >
      <Icon className={cn("mt-0.5 size-5 shrink-0", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-danger")} aria-hidden />
      <div className="min-w-0">
        <p className="text-[14px] font-semibold text-ink">{title}</p>
        <p className="text-[13px] text-muted">
          {total} {total === 1 ? "face" : "faces"} in the photo{parts.length ? ` · ${parts.join(" · ")}` : ""}
        </p>
      </div>
    </div>
  );
}

export function CaptureResultList({
  result,
  activeIndex,
  onActivate,
}: {
  result: CaptureResult;
  activeIndex?: number | null;
  onActivate?: (index: number | null) => void;
}) {
  return (
    <ul className="space-y-2" aria-label="Result for each face">
      {result.results.map((face: CaptureFaceResult) => {
        const meta = statusMeta(face.status, result.action);
        const active = activeIndex === face.face_index;
        return (
          <li
            key={face.face_index}
            tabIndex={0}
            data-face-index={face.face_index}
            data-status={face.status}
            onMouseEnter={() => onActivate?.(face.face_index)}
            onMouseLeave={() => onActivate?.(null)}
            onFocus={() => onActivate?.(face.face_index)}
            onBlur={() => onActivate?.(null)}
            className={cn(
              "flex items-start gap-3 rounded-tile bg-white/[0.045] p-3 ring-1 ring-inset ring-white/[0.08] outline-none focus-visible:ring-2 focus-visible:ring-accent-ink",
              active && "bg-white/[0.08]",
            )}
          >
            <span className="mt-0.5 inline-flex h-6 shrink-0 items-center rounded-md bg-white/[0.1] px-2 text-xs font-bold text-ink">
              Face {face.face_index}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate text-sm font-semibold text-ink">
                  {face.employee_name ? (
                    <>
                      {face.employee_name} <span className="font-normal text-muted">({face.emp_code})</span>
                    </>
                  ) : (
                    <span className="text-muted">{face.status === "poor_face_quality" ? "Not identified" : "Unknown person"}</span>
                  )}
                </span>
                <Badge tone={meta.tone} dot>
                  {meta.label}
                </Badge>
              </div>
              <p className="mt-0.5 text-[13px] text-muted">
                {face.status === "verified_and_recorded" && face.recorded_at ? `At ${formatTime(face.recorded_at)}. ` : ""}
                {face.message}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- the group flow

type Phase = "capture" | "verifying" | "done" | "failed";

interface Detection {
  image: Blob;
  data?: DetectResult;
  error?: ApiError;
}

const asApiError = (err: unknown) => (err instanceof ApiError ? err : new ApiError(0, "Something went wrong. Try again.", "UNKNOWN"));

/**
 * Group attendance at the punch station: one photo, everyone in it is identified by the server
 * and punched independently. The face boxes and results always belong to the photo on screen:
 * a new photo clears them, and a late answer for an older photo is ignored.
 */
export function GroupPunchFlow({ onRecorded }: { onRecorded?: (result: CaptureResult) => void }) {
  const [action, setAction] = useState<PunchAction>("punch_in");
  const [image, setImage] = useState<Blob | null>(null);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [phase, setPhase] = useState<Phase>("capture");
  const [result, setResult] = useState<{ image: Blob; data: CaptureResult } | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [activeFace, setActiveFace] = useState<number | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const imageRef = useRef<Blob | null>(null);
  const requestKey = useRef<{ image: Blob; action: PunchAction; key: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onImage = useCallback((blob: Blob | null) => {
    imageRef.current = blob;
    setImage(blob);
    setResult(null);
    setFailure(null);
    setActiveFace(null);
    setPhase("capture");
    setDetection(blob ? { image: blob } : null);
    if (!blob) return;
    apiUpload<DetectResult>("/attendance/capture/detect", {}, blob)
      .then((data) => {
        if (mounted.current && imageRef.current === blob) setDetection({ image: blob, data });
      })
      .catch((err: unknown) => {
        if (mounted.current && imageRef.current === blob) setDetection({ image: blob, error: asApiError(err) });
      });
  }, []);

  const changeAction = (next: PunchAction) => {
    setAction(next);
    setResult(null);
    setFailure(null);
    setPhase("capture");
  };

  const submit = async () => {
    if (!image) return;
    const current = requestKey.current;
    if (!current || current.image !== image || current.action !== action) {
      requestKey.current = { image, action, key: newRequestKey() };
    }
    setPhase("verifying");
    setFailure(null);
    try {
      const data = await apiUpload<CaptureResult>(
        "/attendance/capture",
        { action, mode: "multi" },
        image,
        idempotencyHeader(requestKey.current!.key),
      );
      if (!mounted.current || imageRef.current !== image) return; // the photo changed meanwhile
      setResult({ image, data });
      setPhase("done");
      onRecorded?.(data);
    } catch (err) {
      if (!mounted.current || imageRef.current !== image) return;
      setFailure(asApiError(err));
      setPhase("failed");
    }
  };

  const restart = () => {
    onImage(null);
    setCameraKey((k) => k + 1);
  };

  const shownResult = result && result.image === image ? result.data : null;
  const shownDetection = detection && detection.image === image ? detection : null;
  const detected = shownDetection?.data;
  const overlayFaces: OverlayFace[] | null = shownResult
    ? shownResult.results.map((r) => {
        const meta = statusMeta(r.status, shownResult.action);
        return { face_index: r.face_index, bounding_box: r.bounding_box, tone: meta.tone, description: `Face ${r.face_index}: ${meta.label}` };
      })
    : detected
      ? detected.faces.map((f) => ({
          face_index: f.face_index,
          bounding_box: f.bounding_box,
          tone: f.usable ? "accent" : "warning",
          description: `Face ${f.face_index}: ${f.usable ? "found" : f.message}`,
        }))
      : null;
  const frameSize = shownResult ?? detected;

  const detecting = !!image && !!shownDetection && !shownDetection.data && !shownDetection.error;
  let blocker: string | null = null;
  if (detected) {
    if (detected.faces_detected === 0) blocker = "No face was found in this photo. Retake it with everyone facing the camera in good light.";
    else if (detected.faces_detected > detected.max_faces)
      blocker = `${detected.faces_detected} faces were found; at most ${detected.max_faces} can be processed at once. Take separate photos of smaller groups.`;
    else if (detected.usable_faces === 0) blocker = "No face is clear enough to identify. Move closer, face the camera, and retake the photo.";
  }
  const verb = action === "punch_in" ? "punch in" : "punch out";
  const hint = failure ? FAILURE_HINTS[failure.code] : null;
  const notRecorded = shownResult ? shownResult.results.length - shownResult.summary.recorded : 0;

  return (
    <div className="space-y-4">
      <Segmented
        label="Action for everyone in the photo"
        value={action}
        onChange={changeAction}
        disabled={phase === "verifying"}
        size="lg"
        options={[
          { value: "punch_in", label: "Punch in", icon: <LogIn aria-hidden /> },
          { value: "punch_out", label: "Punch out", icon: <LogOut aria-hidden /> },
        ]}
      />

      <CameraCapture
        key={cameraKey}
        onChange={onImage}
        disabled={phase === "verifying"}
        overlay={
          <>
            {overlayFaces && frameSize && image && (
              <FaceOverlay
                imageWidth={frameSize.image_width}
                imageHeight={frameSize.image_height}
                faces={overlayFaces}
                activeIndex={activeFace}
                onActivate={setActiveFace}
              />
            )}
            {phase === "verifying" && <ScanOverlay />}
          </>
        }
      />

      <div aria-live="polite" className="space-y-3">
        {image && detecting && phase === "capture" && (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <ScanFace className="size-4 shrink-0" aria-hidden /> Looking for faces…
          </p>
        )}
        {image && detected && phase === "capture" && !blocker && (
          <p className="flex items-center gap-2 rounded-control border border-accent/30 bg-accent/10 px-3 py-2.5 text-[13px] text-accent-ink">
            <Users className="size-4 shrink-0" aria-hidden />
            {detected.faces_detected === 1 ? "1 face found." : `${detected.faces_detected} faces found.`}
            {detected.usable_faces < detected.faces_detected &&
              ` ${detected.faces_detected - detected.usable_faces} ${detected.faces_detected - detected.usable_faces === 1 ? "is" : "are"} unclear and will not be identified.`}{" "}
            Check that everyone is boxed, then verify.
          </p>
        )}
        {image && shownDetection?.error && phase === "capture" && (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <Info className="size-4 shrink-0" aria-hidden /> Face preview unavailable ({shownDetection.error.message}). You can still verify.
          </p>
        )}
        {image && blocker && phase === "capture" && (
          <p role="alert" className="rounded-control border border-warning/35 bg-warning/10 px-3 py-2.5 text-[13px] text-warning">
            {blocker}
          </p>
        )}
        {phase === "verifying" && (
          <p className="flex items-center gap-2 rounded-control border border-accent/30 bg-accent/10 px-3 py-2.5 text-[13px] text-accent-ink">
            <ScanFace className="size-4 shrink-0" aria-hidden />
            Identifying everyone in the photo…
          </p>
        )}
        {phase === "failed" && failure && (
          <div role="alert" className="rounded-control border border-danger/35 bg-danger/10 px-3.5 py-3">
            <p className="flex items-start gap-2 text-[13.5px] font-semibold text-danger">
              <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {failure.message}
            </p>
            <p className="mt-1 pl-6 text-[13px] text-muted">
              {failure.status >= 400 && failure.status < 500 && failure.code !== "REQUEST_IN_PROGRESS"
                ? `${hint ?? ""} Nothing was recorded.`.trim()
                : "The outcome is not known: the server may or may not have saved some punches."}{" "}
              Trying again with the same photo is safe and shows the result: nobody is punched twice.
            </p>
          </div>
        )}
        {shownResult && (
          <>
            <CaptureSummaryBanner result={shownResult} />
            {shownResult.warnings.map((w) => (
              <p key={w} className="flex items-start gap-2 text-[13px] text-warning">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {w}
              </p>
            ))}
            <CaptureResultList result={shownResult} activeIndex={activeFace} onActivate={setActiveFace} />
            {notRecorded > 0 && (
              <p className="text-[13px] text-muted">
                People who were not recorded can step forward for a new photo. Anyone already recorded will simply show as done.
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 xs:flex-row">
        {phase === "done" ? (
          <Button variant="primary" size="lg" className="flex-1" onClick={restart} icon={<Camera aria-hidden />}>
            New photo
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="flex-1"
            disabled={!image || phase === "verifying" || detecting || !!blocker}
            loading={phase === "verifying"}
            onClick={() => void submit()}
            icon={action === "punch_in" ? <LogIn aria-hidden /> : <LogOut aria-hidden />}
          >
            {phase === "verifying" ? "Identifying…" : phase === "failed" ? "Try again" : `Identify and ${verb}`}
          </Button>
        )}
        {phase === "failed" && (
          <Button size="lg" onClick={restart} icon={<RotateCcw aria-hidden />}>
            Retake
          </Button>
        )}
      </div>
    </div>
  );
}
