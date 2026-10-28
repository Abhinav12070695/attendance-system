/**
 * Camera modes and group attendance (frontend scenarios 39-47 of the multi-face requirements;
 * 48, narrow screens, is covered by the Playwright responsive suite).
 */
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiUpload } from "../lib/api";
import { containRect, placeBox } from "../lib/faceGeometry";
import type { CaptureResult, DetectResult } from "../lib/types";
import { CameraCapture } from "../components/CameraCapture";
import { CaptureResultList, CaptureSummaryBanner, FaceOverlay, GroupPunchFlow } from "../components/GroupCapture";
import { PunchFlow } from "../components/attendance";
import { ToastProvider } from "../components/Toast";
import { PunchStationPage } from "../pages/admin/PunchStationPage";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, apiUpload: vi.fn() };
});
const upload = vi.mocked(apiUpload);

// ---------------------------------------------------------------- fixtures

const detection: DetectResult = {
  request_id: "d1",
  image_width: 400,
  image_height: 300,
  faces_detected: 2,
  usable_faces: 2,
  max_faces: 10,
  faces: [
    { face_index: 1, bounding_box: { x: 40, y: 60, width: 80, height: 100 }, usable: true, issue: null, message: "Face found." },
    { face_index: 2, bounding_box: { x: 240, y: 60, width: 80, height: 100 }, usable: true, issue: null, message: "Face found." },
  ],
};

const partial: CaptureResult = {
  request_id: "r1",
  mode: "multi",
  action: "punch_in",
  status: "partial",
  image_width: 400,
  image_height: 300,
  faces_detected: 2,
  faces_processed: 2,
  warnings: [],
  summary: { recorded: 1, already_done: 0, not_checked_in: 0, unrecognized: 1, ambiguous: 0, poor_quality: 0, inactive: 0, failed: 0 },
  results: [
    {
      face_index: 1, bounding_box: { x: 40, y: 60, width: 80, height: 100 }, status: "verified_and_recorded",
      employee_id: "e1", emp_code: "FW-001", employee_name: "Asha Rao", attendance_action: "punch_in",
      attendance_status: "open", attendance_id: "a1", recorded_at: "2026-10-19T03:30:00Z", message: "Punch-in recorded.",
    },
    {
      face_index: 2, bounding_box: { x: 240, y: 60, width: 80, height: 100 }, status: "unrecognized",
      employee_id: null, emp_code: null, employee_name: null, attendance_action: "punch_in",
      attendance_status: null, attendance_id: null, recorded_at: null, message: "Not recognised as a registered employee. No attendance recorded.",
    },
  ],
};

let frame = { width: 800, height: 600 };
let resizeCallbacks: (() => void)[] = [];

beforeEach(() => {
  frame = { width: 800, height: 600 };
  resizeCallbacks = [];
  globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
  globalThis.URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => frame.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => frame.height);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: () => void) {
        resizeCallbacks.push(() => this.cb());
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  upload.mockReset();
});

function photo(name = "group.jpg") {
  return new File([new Uint8Array([0xff, 0xd8, 0xff, name.length])], name, { type: "image/jpeg" });
}

async function choosePhoto(container: HTMLElement, file = photo()) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  await userEvent.upload(input, file);
}

function boxes(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-testid=face-overlay] [data-face-index]"));
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Routes the mocked apiUpload by path. */
function routeUploads(handlers: { detect?: () => Promise<unknown>; capture?: () => Promise<unknown> }) {
  upload.mockImplementation(((path: string) => {
    if (path === "/attendance/capture/detect") return handlers.detect ? handlers.detect() : Promise.resolve(detection);
    if (path === "/attendance/capture") return handlers.capture ? handlers.capture() : Promise.resolve(partial);
    return Promise.reject(new Error(`unexpected ${path}`));
  }) as typeof apiUpload);
}

// ---------------------------------------------------------------- geometry (42)

describe("face box geometry", () => {
  it("fits the photo inside the frame like object-fit: contain", () => {
    expect(containRect(800, 600, 400, 300)).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    const wide = containRect(800, 400, 400, 300);
    expect(wide.width).toBeCloseTo(533.333, 2);
    expect(wide.x).toBeCloseTo(133.333, 2);
    expect([wide.y, wide.height]).toEqual([0, 400]);
    expect(containRect(300, 600, 400, 300)).toEqual({ x: 0, y: 187.5, width: 300, height: 225 });
    expect(containRect(0, 600, 400, 300).width).toBe(0);
  });

  it("scales boxes with the displayed photo and flips them for a mirrored view", () => {
    const frame = containRect(800, 600, 400, 300);
    const box = { x: 40, y: 60, width: 80, height: 100 };
    expect(placeBox(box, 400, 300, frame)).toEqual({ x: 80, y: 120, width: 160, height: 200 });
    expect(placeBox(box, 400, 300, frame, true)).toEqual({ x: 800 - 80 - 160, y: 120, width: 160, height: 200 });
    const letterboxed = containRect(300, 600, 400, 300);
    expect(placeBox(box, 400, 300, letterboxed)).toEqual({ x: 30, y: 187.5 + 45, width: 60, height: 75 });
  });
});

// ---------------------------------------------------------------- overlay and results (41, 43, 44)

describe("FaceOverlay", () => {
  const faces = detection.faces.map((f) => ({ face_index: f.face_index, bounding_box: f.bounding_box, tone: "accent" as const, description: `Face ${f.face_index}: found` }));

  it("draws one labelled box per face and keeps them aligned when the frame is resized", () => {
    const { container } = render(<FaceOverlay imageWidth={400} imageHeight={300} faces={faces} />);
    const [first, second] = boxes(container);
    expect(screen.getByText("Face 1")).toBeInTheDocument();
    expect(screen.getByText("Face 2")).toBeInTheDocument();
    expect(first.style.left).toBe("80px");
    expect(second.style.left).toBe("480px");
    expect(screen.getByRole("img", { name: "Face 2: found" })).toBe(second);

    frame = { width: 400, height: 600 }; // portrait phone: photo letterboxed vertically
    act(() => resizeCallbacks.forEach((cb) => cb()));
    const [resized] = boxes(container);
    expect(resized.style.left).toBe("40px");
    expect(resized.style.top).toBe(`${150 + 60}px`);
    expect(resized.style.width).toBe("80px");
  });

  it("mirrors box positions but not the labels", () => {
    const { container } = render(<FaceOverlay imageWidth={400} imageHeight={300} faces={faces} mirrored />);
    const [first] = boxes(container);
    expect(first.style.left).toBe(`${800 - 80 - 160}px`);
    expect(within(first).getByText("Face 1")).toBeInTheDocument();
  });
});

describe("Capture results", () => {
  it("shows each face's result against its own face number", () => {
    render(<CaptureResultList result={partial} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveAttribute("data-face-index", "1");
    expect(rows[0]).toHaveTextContent("Face 1");
    expect(rows[0]).toHaveTextContent("Asha Rao");
    expect(rows[0]).toHaveTextContent("Punched in");
    expect(rows[1]).toHaveTextContent("Face 2");
    expect(rows[1]).toHaveTextContent("Unknown person");
    expect(rows[1]).toHaveTextContent("Not recognised");
    expect(rows[1]).not.toHaveTextContent("Asha");
  });

  it("reports partial success honestly", () => {
    render(<CaptureSummaryBanner result={partial} />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveAttribute("data-status", "partial");
    expect(banner).toHaveTextContent("Punch-in recorded for 1 of 2 faces");
    expect(banner).toHaveTextContent("1 not recognised");
  });

  it("a repeat photo of people already done is a warning, not an error", () => {
    const repeat: CaptureResult = {
      ...partial,
      status: "none_recorded",
      summary: { ...partial.summary, recorded: 0, unrecognized: 0, already_done: 2 },
      results: partial.results.map((r) => ({ ...r, status: "already_checked_in" as const })),
    };
    render(<CaptureSummaryBanner result={repeat} />);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing new was recorded");
    expect(screen.getByRole("status")).toHaveTextContent("2 already done");
  });

  it("does not claim success when nothing was recorded", () => {
    const none: CaptureResult = { ...partial, status: "none_recorded", summary: { ...partial.summary, recorded: 0, unrecognized: 2 } };
    render(<CaptureSummaryBanner result={none} />);
    expect(screen.getByRole("status")).toHaveTextContent("Nothing was recorded");
  });
});

// ---------------------------------------------------------------- the group flow (43, 45, 46, 47)

describe("GroupPunchFlow", () => {
  it("previews the faces, then shows a result for each face (loading state while identifying)", async () => {
    const capture = deferred<CaptureResult>();
    routeUploads({ capture: () => capture.promise });
    const onRecorded = vi.fn();
    const { container } = render(<GroupPunchFlow onRecorded={onRecorded} />);
    const verify = screen.getByRole("button", { name: /Identify and punch in/ });
    expect(verify).toBeDisabled();

    await choosePhoto(container);
    expect(await screen.findByText(/2 faces found/)).toBeInTheDocument();
    expect(boxes(container)).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: /Identify and punch in/ }));
    expect(screen.getByRole("button", { name: /Identifying/ })).toBeDisabled();
    expect(screen.getByText("Identifying everyone in the photo…")).toBeInTheDocument();

    await act(async () => capture.resolve(partial));
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 faces");
    expect(screen.getByRole("img", { name: "Face 1: Punched in" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Face 2: Not recognised" })).toBeInTheDocument();
    expect(onRecorded).toHaveBeenCalledWith(partial);

    // Hovering a result highlights its own box.
    fireEvent.mouseEnter(screen.getAllByRole("listitem")[1]);
    expect(boxes(container)[0].className).toMatch(/opacity-50/);
    expect(boxes(container)[1].className).not.toMatch(/opacity-50/);

    const [path, fields, , headers] = upload.mock.calls.find((c) => c[0] === "/attendance/capture")!;
    expect(path).toBe("/attendance/capture");
    expect(fields).toEqual({ action: "punch_in", mode: "multi" });
    expect(headers?.["Idempotency-Key"]).toMatch(/^[A-Za-z0-9-]{8,}$/);
  });

  it("retries a failed request with the same request ID and shows no success meanwhile", async () => {
    let attempt = 0;
    routeUploads({
      capture: () => (++attempt === 1 ? Promise.reject(new ApiError(0, "Could not reach the server.", "NETWORK")) : Promise.resolve(partial)),
    });
    const onRecorded = vi.fn();
    const { container } = render(<GroupPunchFlow onRecorded={onRecorded} />);
    await choosePhoto(container);
    await screen.findByText(/2 faces found/);
    await userEvent.click(screen.getByRole("button", { name: /Identify and punch in/ }));

    expect(await screen.findByText("Could not reach the server.")).toBeInTheDocument();
    expect(screen.getByText(/nobody is punched twice/)).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Punched in")).toBeNull();
    expect(onRecorded).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 of 2 faces"));
    const keys = upload.mock.calls.filter((c) => c[0] === "/attendance/capture").map((c) => c[3]?.["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("uses a new request ID for a new photo or a different action", async () => {
    routeUploads({});
    const { container } = render(<GroupPunchFlow />);
    await choosePhoto(container, photo("a.jpg"));
    await screen.findByText(/2 faces found/);
    await userEvent.click(screen.getByRole("button", { name: /Identify and punch in/ }));
    await screen.findByRole("status");
    await userEvent.click(screen.getByRole("radio", { name: "Punch out" }));
    expect(screen.queryByRole("status")).toBeNull(); // the punch-in result is not shown for a punch-out
    await userEvent.click(screen.getByRole("button", { name: /Identify and punch out/ }));
    await screen.findByRole("status");
    const calls = upload.mock.calls.filter((c) => c[0] === "/attendance/capture");
    expect(calls[1][1]).toEqual({ action: "punch_out", mode: "multi" });
    expect(calls[0][3]?.["Idempotency-Key"]).not.toBe(calls[1][3]?.["Idempotency-Key"]);
  });

  it("never shows an older photo's faces or results on a new photo", async () => {
    const slowDetect = deferred<DetectResult>();
    let detectCalls = 0;
    routeUploads({ detect: () => (++detectCalls === 1 ? slowDetect.promise : Promise.resolve({ ...detection, faces_detected: 1, usable_faces: 1, faces: [detection.faces[0]] })) });
    const { container } = render(<GroupPunchFlow />);
    await choosePhoto(container, photo("first.jpg"));
    await choosePhoto(container, photo("second-photo.jpg"));
    expect(await screen.findByText(/1 face found/)).toBeInTheDocument();
    await act(async () => slowDetect.resolve(detection)); // late answer for the first photo
    expect(boxes(container)).toHaveLength(1);
    expect(screen.queryByText(/2 faces found/)).toBeNull();
  });

  it("blocks verification when the preview finds no face", async () => {
    routeUploads({ detect: () => Promise.resolve({ ...detection, faces_detected: 0, usable_faces: 0, faces: [] }) });
    const { container } = render(<GroupPunchFlow />);
    await choosePhoto(container);
    expect(await screen.findByText(/No face was found in this photo/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Identify and punch in/ })).toBeDisabled();
  });

  it("still allows verification if only the preview fails", async () => {
    routeUploads({ detect: () => Promise.reject(new ApiError(503, "Face processing is temporarily unavailable.", "FACE_ENGINE_ERROR")) });
    const { container } = render(<GroupPunchFlow />);
    await choosePhoto(container);
    expect(await screen.findByText(/Face preview unavailable/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Identify and punch in/ })).toBeEnabled();
  });

  it("server errors never produce success indicators", async () => {
    routeUploads({ capture: () => Promise.reject(new ApiError(500, "Something went wrong on the server.", "SERVER_ERROR")) });
    const onRecorded = vi.fn();
    const { container } = render(<GroupPunchFlow onRecorded={onRecorded} />);
    await choosePhoto(container);
    await screen.findByText(/2 faces found/);
    await userEvent.click(screen.getByRole("button", { name: /Identify and punch in/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong on the server.");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Punched in")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("The outcome is not known");
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("request-level refusals say that nothing was recorded", async () => {
    routeUploads({ capture: () => Promise.reject(new ApiError(422, "More than 10 faces are in the photo.", "TOO_MANY_FACES")) });
    const { container } = render(<GroupPunchFlow />);
    await choosePhoto(container);
    await screen.findByText(/2 faces found/);
    await userEvent.click(screen.getByRole("button", { name: /Identify and punch in/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Take separate photos of smaller groups. Nothing was recorded.");
  });

  it("stops the camera when the flow is closed", async () => {
    const stop = vi.fn();
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }), enumerateDevices: vi.fn().mockResolvedValue([]) },
      configurable: true,
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { unmount } = render(<GroupPunchFlow />);
    await userEvent.click(screen.getByRole("button", { name: "Start camera" }));
    await screen.findByRole("button", { name: "Capture photo" });
    unmount();
    expect(stop).toHaveBeenCalled();
  });
});

describe("CameraCapture cleanup", () => {
  it("stops every camera track on unmount", async () => {
    const stops = [vi.fn(), vi.fn()];
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => stops.map((stop) => ({ stop })) }), enumerateDevices: vi.fn().mockResolvedValue([]) },
      configurable: true,
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { unmount } = render(<CameraCapture onChange={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Start camera" }));
    await screen.findByRole("button", { name: "Capture photo" });
    unmount();
    stops.forEach((stop) => expect(stop).toHaveBeenCalled());
  });
});

// ---------------------------------------------------------------- mode selector (39, 40)

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function station(initial = "/punch-station") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (ui: ReactNode) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initial]}>
        <ToastProvider>
          {ui}
          <LocationProbe />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return render(wrap(<PunchStationPage />));
}

describe("Punch station camera mode", () => {
  it("switches between one-person and group mode (mouse and keyboard)", async () => {
    station();
    const single = screen.getByRole("radio", { name: "One person" });
    const group = screen.getByRole("radio", { name: "Group" });
    expect(single).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("combobox", { name: "Find employee" })).toBeInTheDocument();

    await userEvent.click(group);
    expect(group).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Group punch")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Find employee" })).toBeNull();
    expect(screen.getByTestId("location")).toHaveTextContent("?mode=group");

    screen.getByRole("radio", { name: "Group" }).focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "One person" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("combobox", { name: "Find employee" })).toBeInTheDocument();
  });

  it("opens in group mode from the link", () => {
    station("/punch-station?mode=group");
    expect(screen.getByRole("radio", { name: "Group" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: /Identify and punch in/ })).toBeInTheDocument();
  });
});

describe("Single-person mode", () => {
  it("explains that only one person may be in the photo", async () => {
    const onSubmit = vi.fn().mockRejectedValue(
      new ApiError(422, "Multiple people detected. Please ensure only one person is visible.", "MULTIPLE_FACES"),
    );
    const { container } = render(<PunchFlow action="punch_in" onSubmit={onSubmit} onDone={() => undefined} />);
    await choosePhoto(container);
    await userEvent.click(screen.getByRole("button", { name: /Verify and punch in/ }));
    expect(await screen.findByText("Multiple people detected. Please ensure only one person is visible.")).toBeInTheDocument();
    expect(screen.getByText("Only the employee should be in the frame.")).toBeInTheDocument();
    expect(onSubmit.mock.calls[0][1]).toMatch(/^[A-Za-z0-9-]{8,}$/); // request ID sent with the photo
  });
});
