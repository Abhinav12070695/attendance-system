import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthContext";
import { CameraCapture } from "../components/CameraCapture";
import { ToastProvider } from "../components/Toast";
import { Pagination } from "../components/ui/table";
import { PunchFlow } from "../components/attendance";
import { LoginPage } from "../pages/auth/LoginPage";
import { ApiError } from "../lib/api";
import type { PunchResult } from "../lib/types";

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <AuthProvider>{ui}</AuthProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => vi.restoreAllMocks());

describe("LoginPage", () => {
  it("requires both fields before calling the API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    render(wrap(<LoginPage />));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1)); // session restore attempt
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter your username.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("can show the password while typing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    render(wrap(<LoginPage />));
    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");
  });

  it("shows the server's message for bad credentials", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ detail: "Invalid username or password.", code: "INVALID_CREDENTIALS" }), { status: 401 }),
    );
    render(wrap(<LoginPage />));
    await userEvent.type(screen.getByLabelText("Username"), "someone");
    await userEvent.type(screen.getByLabelText("Password"), "wrong-pass");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Invalid username or password."));
  });
});

describe("CameraCapture", () => {
  it("explains the secure-context requirement instead of failing silently", async () => {
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    render(<CameraCapture onChange={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Start camera" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/https:\/\/ pages or on http:\/\/localhost/);
    expect(screen.getByRole("button", { name: "Upload photo" })).toBeEnabled();
  });

  it("explains a blocked camera permission", async () => {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")) },
      configurable: true,
    });
    render(<CameraCapture onChange={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Start camera" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Camera access was blocked/));
  });

  it("rejects non-image uploads", async () => {
    const onChange = vi.fn();
    const { container } = render(<CameraCapture onChange={onChange} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(["x"], "notes.txt", { type: "text/plain" }), { applyAccept: false });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a JPEG or PNG image.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("accepts a JPEG upload as the fallback", async () => {
    const onChange = vi.fn();
    globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
    globalThis.URL.revokeObjectURL = vi.fn();
    const { container } = render(<CameraCapture onChange={onChange} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "face.jpg", { type: "image/jpeg" });
    await userEvent.upload(input, file);
    expect(onChange).toHaveBeenCalledWith(file);
    expect(screen.getByRole("button", { name: "Retake" })).toBeInTheDocument();
  });
});

describe("Pagination", () => {
  it("disables navigation at the edges and reports the range", async () => {
    const onPage = vi.fn();
    render(<Pagination page={1} pageSize={20} total={45} onPage={onPage} />);
    expect(screen.getByText("1–20 of 45 records")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPage).toHaveBeenCalledWith(2);
  });
});

describe("CameraCapture photo replacement", () => {
  it("clears the previous photo as soon as a new file is chosen", async () => {
    const onChange = vi.fn();
    globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
    globalThis.URL.revokeObjectURL = vi.fn();
    const { container } = render(<CameraCapture onChange={onChange} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const first = new File([new Uint8Array([0xff, 0xd8, 0xff])], "a.jpg", { type: "image/jpeg" });
    const second = new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], "b.jpg", { type: "image/jpeg" });
    await userEvent.upload(input, first);
    await userEvent.upload(input, second);
    // Sequence: first photo, cleared (null) the moment the second is picked, then the second photo.
    const calls = onChange.mock.calls.map((c) => (c[0] ? (c[0] as File).name : null));
    expect(calls).toEqual([null, "a.jpg", null, "b.jpg"]);
  });
});

describe("PunchFlow", () => {
  const result: PunchResult = {
    action: "punch_in",
    message: "Punch-in recorded.",
    attendance: {
      id: "a1", employee_id: "e1", emp_code: "FW-1", employee_name: "Ravi Kumar", punch_date: "2026-10-19", status: "open",
      punch_in_at: "2026-10-19T03:30:00Z", punch_out_at: null, duration_minutes: null, late_minutes: null,
      punch_in_verification: null, punch_out_verification: null, correction: null,
    },
  };

  async function withPhoto() {
    globalThis.URL.createObjectURL = vi.fn(() => "blob:preview");
    globalThis.URL.revokeObjectURL = vi.fn();
    const onSubmit = vi.fn();
    const onDone = vi.fn();
    const utils = render(<PunchFlow action="punch_in" onSubmit={onSubmit} onDone={onDone} />);
    const input = utils.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(screen.getByRole("button", { name: /Verify and punch in/ })).toBeDisabled();
    await userEvent.upload(input, new File([new Uint8Array([0xff, 0xd8, 0xff])], "face.jpg", { type: "image/jpeg" }));
    return { onSubmit, onDone };
  }

  it("hands the server's result to the page after verification", async () => {
    const { onSubmit, onDone } = await withPhoto();
    onSubmit.mockResolvedValue(result);
    await userEvent.click(screen.getByRole("button", { name: /Verify and punch in/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(result));
  });

  it("explains a failed match and offers a retry", async () => {
    const { onSubmit, onDone } = await withPhoto();
    onSubmit.mockRejectedValue(new ApiError(422, "The face did not match the registered photo.", "FACE_NOT_MATCHED"));
    await userEvent.click(screen.getByRole("button", { name: /Verify and punch in/ }));
    expect(await screen.findByText("The face did not match the registered photo.")).toBeInTheDocument();
    expect(screen.getByText(/Face the camera directly/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});
