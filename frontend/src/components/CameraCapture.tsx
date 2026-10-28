import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Camera, CameraOff, ImageUp, RefreshCw, SwitchCamera } from "lucide-react";
import { MAX_UPLOAD_BYTES, drawToJpeg, prepareUpload } from "../lib/image";
import { Button } from "./ui/button";
import { cn } from "../lib/utils";

/**
 * Camera capture with upload fallback.
 * - Camera permission is requested only when the person clicks "Start camera".
 * - getUserMedia requires a secure context: https:// or http://localhost.
 * - Front and rear cameras can be switched on devices that have both.
 * - The camera stops when the component unmounts, a photo is taken, or the tab is hidden.
 * - Captures and uploads are resized to at most 1280 px JPEG before they are handed on.
 */

type CameraState = "idle" | "starting" | "live" | "captured" | "error";
type Facing = "user" | "environment";

const ACCEPTED = ["image/jpeg", "image/png"];

function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access was blocked. Allow camera access in the browser's site settings, or upload a photo instead.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found on this device. Upload a photo instead.";
    case "NotReadableError":
    case "AbortError":
      return "The camera is in use by another application. Close it and try again, or upload a photo.";
    default:
      return "The camera could not be started. Upload a photo instead.";
  }
}

export function CameraCapture({
  onChange,
  disabled,
  overlay,
  frameClassName,
}: {
  onChange: (image: Blob | null) => void;
  disabled?: boolean;
  /** Drawn over the preview (e.g. verification progress). */
  overlay?: ReactNode;
  frameClassName?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<CameraState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [facing, setFacing] = useState<Facing>("user");
  const [cameraCount, setCameraCount] = useState(0);
  const [processing, setProcessing] = useState(false);

  const secure = typeof window !== "undefined" && window.isSecureContext;
  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => stopStream, [stopStream]);

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  // Release the camera when the tab goes to the background (phones keep the light on otherwise).
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && streamRef.current) {
        stopStream();
        setState("idle");
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [stopStream]);

  const setImage = useCallback(
    (blob: Blob | null) => {
      setPreview(blob ? URL.createObjectURL(blob) : null);
      onChange(blob);
    },
    [onChange],
  );

  const start = async (wanted: Facing = facing) => {
    setError(null);
    setImage(null);
    if (!secure) {
      setState("error");
      setError(
        "The camera only works on https:// pages or on http://localhost. Open the app over HTTPS (see the README), or upload a photo.",
      );
      return;
    }
    if (!supported) {
      setState("error");
      setError("This browser does not support camera access. Upload a photo instead.");
      return;
    }
    stopStream();
    setState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: wanted }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      setFacing(wanted);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setState("live");
      // Device labels and counts are only available after permission is granted.
      const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []);
      setCameraCount((devices ?? []).filter((d) => d.kind === "videoinput").length);
    } catch (err) {
      stopStream();
      setState("error");
      setError(cameraErrorMessage(err));
    }
  };

  const capture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      setError("The camera is not ready yet. Wait a moment and try again.");
      return;
    }
    setProcessing(true);
    try {
      const blob = await drawToJpeg(video, video.videoWidth, video.videoHeight);
      stopStream();
      setState("captured");
      setImage(blob);
    } catch {
      setError("The photo could not be captured. Try again.");
    } finally {
      setProcessing(false);
    }
  };

  const retake = () => {
    setImage(null);
    void start();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) {
      setError("Choose a JPEG or PNG image.");
      return;
    }
    // Drop the previous photo at once: while the new one is being resized, the old one must
    // not remain selected (a quick click on "Register"/"Verify" would submit the wrong photo).
    setImage(null);
    setError(null);
    setProcessing(true);
    try {
      const prepared = await prepareUpload(file);
      if (prepared.size > MAX_UPLOAD_BYTES) {
        setError("The image is larger than 5 MB even after resizing. Choose a smaller photo.");
        return;
      }
      stopStream();
      setError(null);
      setState("captured");
      setImage(prepared);
    } catch {
      setError("The image could not be read. Choose a different JPEG or PNG photo.");
    } finally {
      setProcessing(false);
    }
  };

  const busy = disabled || processing;

  return (
    <div className="space-y-3">
      <div
        className={cn(
          "relative mx-auto aspect-[4/3] max-h-[60dvh] w-full max-w-full overflow-hidden rounded-tile bg-[#03060f] ring-1 ring-inset ring-white/15 short:max-h-[46dvh]",
          frameClassName,
        )}
      >
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="Camera preview"
          // Mirror only the front camera, like a mirror; the rear camera shows the scene as is.
          className={cn("h-full w-full object-cover", facing === "user" && "-scale-x-100", state === "live" ? "block" : "hidden")}
        />
        {preview && state === "captured" && <img src={preview} alt="Captured photo" className="h-full w-full object-contain" />}
        {state !== "live" && state !== "captured" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted">
            <span className="flex size-12 items-center justify-center rounded-full bg-white/[0.06] ring-1 ring-inset ring-white/15">
              {state === "error" ? <CameraOff className="size-5" aria-hidden /> : <Camera className="size-5" aria-hidden />}
            </span>
            <span>{state === "starting" ? "Waiting for camera permission…" : "Start the camera or upload a photo"}</span>
          </div>
        )}
        {state === "live" && (
          // Framing guide only; it does not detect anything.
          <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 h-[64%] w-[42%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-2 border-white/50 shadow-[0_0_0_9999px_rgb(3_6_15/0.35)]" />
        )}
        {overlay}
      </div>

      {error && (
        <p role="alert" className="rounded-control border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger">
          {error}
        </p>
      )}

      {/* Stacked full-width on very narrow phones, side by side from 360 px. */}
      <div className="grid grid-cols-1 gap-2 xs:flex xs:flex-wrap">
        {state === "live" ? (
          <>
            <Button variant="primary" onClick={capture} disabled={busy} loading={processing} icon={<Camera className="h-4 w-4" />} className="flex-1 sm:flex-none">
              Capture photo
            </Button>
            {cameraCount > 1 && (
              <Button
                variant="secondary"
                onClick={() => void start(facing === "user" ? "environment" : "user")}
                disabled={busy}
                icon={<SwitchCamera className="h-4 w-4" />}
                aria-label={facing === "user" ? "Switch to rear camera" : "Switch to front camera"}
              >
                <span className="hidden sm:inline">Switch camera</span>
              </Button>
            )}
          </>
        ) : state === "captured" ? (
          <Button variant="secondary" onClick={retake} disabled={busy} icon={<RefreshCw className="h-4 w-4" />} className="flex-1 sm:flex-none">
            Retake
          </Button>
        ) : (
          <Button
            variant="secondary"
            onClick={() => void start()}
            loading={state === "starting"}
            disabled={busy}
            icon={<Camera className="h-4 w-4" />}
            className="flex-1 sm:flex-none"
          >
            Start camera
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          loading={processing && state !== "live"}
          icon={<ImageUp className="h-4 w-4" />}
          className="flex-1 sm:flex-none"
        >
          Upload photo
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}
