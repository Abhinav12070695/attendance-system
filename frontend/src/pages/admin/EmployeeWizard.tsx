import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, CheckCircle2, CircleAlert, Eye, KeyRound, Loader2, RotateCcw, ScanFace, ShieldCheck, UserPlus } from "lucide-react";
import { ApiError, apiGet, apiSend, apiUpload } from "../../lib/api";
import type { Employee, FaceCheck, Paged, User } from "../../lib/types";
import { aadhaarField, empCodeField, nameField, passwordField, usernameField } from "../../lib/validation";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Field, FormError } from "../../components/ui/field";
import { Input, PasswordInput } from "../../components/ui/input";
import { PageHeader, Switch } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";
import { CameraCapture } from "../../components/CameraCapture";
import { PasswordMeter } from "../../components/PasswordMeter";
import { useToast } from "../../components/Toast";

const STEPS = ["Details", "Photo", "Sign-in", "Review"] as const;

const detailsSchema = z.object({ emp_code: empCodeField, name: nameField, aadhaar: aadhaarField });
type DetailsIn = z.input<typeof detailsSchema>;
type Details = z.output<typeof detailsSchema>;

const accountSchema = z
  .object({ username: usernameField, password: passwordField, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The passwords do not match.", path: ["confirm"] });
type AccountIn = z.input<typeof accountSchema>;
type Account = z.output<typeof accountSchema>;

type TaskState = "pending" | "running" | "done" | "failed" | "skipped";

function StepIndicator({ current }: { current: number }) {
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="Registration steps">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={label} className="min-w-0" aria-current={active ? "step" : undefined}>
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ring-1 ring-inset",
                  done ? "bg-success/20 text-success ring-success/40" : active ? "bg-gradient-to-br from-accent-strong to-[#7a55f0] text-white ring-white/20" : "bg-white/[0.05] text-subtle ring-white/15",
                )}
              >
                {done ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : i + 1}
              </span>
              <span className={cn("hidden truncate text-[13px] font-semibold sm:block", active ? "text-ink" : done ? "text-success" : "text-subtle")}>{label}</span>
            </div>
            <span className="mt-1 block truncate text-2xs font-semibold text-subtle sm:hidden">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function suggestUsername(name: string): string {
  const parts = name.toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const base = parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1][0]}` : parts[0];
  return base.slice(0, 32).padEnd(3, "1");
}

export function EmployeeWizard() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [details, setDetails] = useState<Details | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [check, setCheck] = useState<{ state: "idle" | "checking" | "ok" | "failed"; result?: FaceCheck; error?: string }>({ state: "idle" });
  const [skipFace, setSkipFace] = useState(false);
  const [wantAccount, setWantAccount] = useState(true);
  const [account, setAccount] = useState<Account | null>(null);
  const [cameraKey, setCameraKey] = useState(0);

  // Saving, with recovery: each part is done once; a retry continues where it failed.
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [tasks, setTasks] = useState<{ create: TaskState; face: TaskState; account: TaskState }>({ create: "pending", face: "pending", account: "pending" });
  const [taskError, setTaskError] = useState<{ task: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!photo) {
      setPhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const detailsForm = useForm<DetailsIn, unknown, Details>({ resolver: zodResolver(detailsSchema), defaultValues: { emp_code: "", name: "", aadhaar: "" } });
  const accountForm = useForm<AccountIn, unknown, Account>({ resolver: zodResolver(accountSchema), defaultValues: { username: "", password: "", confirm: "" } });
  const [checkingCode, setCheckingCode] = useState(false);

  const submitDetails = detailsForm.handleSubmit(async (values) => {
    setCheckingCode(true);
    try {
      // Catch a duplicate ID now rather than at the end.
      const existing = await apiGet<Paged<Employee>>("/employees", { search: values.emp_code, page_size: 50 });
      if (!employee && existing.items.some((e) => e.emp_code === values.emp_code)) {
        detailsForm.setError("emp_code", { message: `Employee ID ${values.emp_code} already exists.` });
        return;
      }
    } catch {
      /* the server checks again when saving */
    } finally {
      setCheckingCode(false);
    }
    setDetails(values);
    if (!accountForm.getValues("username")) accountForm.setValue("username", suggestUsername(values.name));
    setStep(1);
  });

  const runCheck = async () => {
    if (!photo) return;
    setCheck({ state: "checking" });
    try {
      const result = await apiUpload<FaceCheck>("/employees/face-check", {}, photo);
      setCheck({ state: "ok", result });
    } catch (err) {
      setCheck({ state: "failed", error: err instanceof ApiError ? err.message : "The photo could not be checked." });
    }
  };

  const submitAccount = accountForm.handleSubmit((values) => {
    setAccount(values);
    setStep(3);
  });

  const useFace = !skipFace && !!photo && check.state === "ok";

  const save = async () => {
    if (!details) return;
    setSaving(true);
    setTaskError(null);
    let current = employee;
    try {
      if (!current) {
        setTasks((t) => ({ ...t, create: "running" }));
        try {
          current = await apiSend<Employee>("POST", "/employees", { emp_code: details.emp_code, name: details.name, aadhaar: details.aadhaar || null });
          setEmployee(current);
          setTasks((t) => ({ ...t, create: "done" }));
        } catch (err) {
          setTasks((t) => ({ ...t, create: "failed" }));
          throw { task: "create", err };
        }
      }
      if (useFace && tasks.face !== "done") {
        setTasks((t) => ({ ...t, face: "running" }));
        try {
          current = await apiUpload<Employee>(`/employees/${current.id}/face`, {}, photo!);
          setEmployee(current);
          setTasks((t) => ({ ...t, face: "done" }));
        } catch (err) {
          setTasks((t) => ({ ...t, face: "failed" }));
          throw { task: "face", err };
        }
      } else if (!useFace) setTasks((t) => ({ ...t, face: "skipped" }));
      if (wantAccount && account && tasks.account !== "done") {
        setTasks((t) => ({ ...t, account: "running" }));
        try {
          await apiSend<User>("POST", "/users", { username: account.username, full_name: details.name, password: account.password, role: "user", employee_id: current.id });
          setTasks((t) => ({ ...t, account: "done" }));
        } catch (err) {
          setTasks((t) => ({ ...t, account: "failed" }));
          throw { task: "account", err };
        }
      } else if (!wantAccount) setTasks((t) => ({ ...t, account: "skipped" }));
      void queryClient.invalidateQueries({ queryKey: ["employees"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      toast.success(`${details.name} registered.`);
      setStep(4);
    } catch (failure) {
      const { task, err } = failure as { task: string; err: unknown };
      const message = err instanceof ApiError ? err.message : "Something went wrong.";
      setTaskError({ task, message });
      if (task === "create" && err instanceof ApiError && err.code === "EMP_CODE_EXISTS") {
        detailsForm.setError("emp_code", { message });
      }
      if (task === "account" && err instanceof ApiError) {
        for (const [field, msg] of Object.entries(err.fieldErrors)) accountForm.setError(field as keyof AccountIn, { message: msg });
      }
      void queryClient.invalidateQueries({ queryKey: ["employees"] });
    } finally {
      setSaving(false);
    }
  };

  const resetWizard = () => {
    detailsForm.reset({ emp_code: "", name: "", aadhaar: "" });
    accountForm.reset({ username: "", password: "", confirm: "" });
    setDetails(null);
    setPhoto(null);
    setCheck({ state: "idle" });
    setSkipFace(false);
    setWantAccount(true);
    setAccount(null);
    setEmployee(null);
    setTasks({ create: "pending", face: "pending", account: "pending" });
    setTaskError(null);
    setCameraKey((k) => k + 1);
    setStep(0);
  };

  const reviewRows = useMemo(
    () =>
      details
        ? [
            { label: "Employee ID", value: details.emp_code },
            { label: "Full name", value: details.name },
            { label: "Aadhaar", value: details.aadhaar ? `XXXX XXXX ${details.aadhaar.slice(-4)}` : "Not provided" },
            { label: "Face", value: useFace ? "Will be enrolled from the checked photo" : "Not enrolled now (cannot punch until registered)" },
            { label: "Sign-in account", value: wantAccount && account ? account.username : "None" },
          ]
        : [],
    [details, useFace, wantAccount, account],
  );

  if (step === 4 && employee) {
    return (
      <div className="mx-auto max-w-2xl">
        <Panel className="p-6 text-center sm:p-8">
          <CheckCircle2 className="mx-auto size-12 text-success" aria-hidden />
          <h1 className="mt-3 text-xl font-bold tracking-tight">{employee.name} is registered</h1>
          <p className="mt-1 text-[13.5px] text-muted">
            {employee.emp_code}. {employee.has_face ? "Face enrolled: ready to punch in." : "No face yet: register it on the employee page before they can punch in."}
            {tasks.account === "done" && account ? ` They can sign in as ${account.username}.` : ""}
          </p>
          <div className="mt-6 flex flex-col justify-center gap-2 xs:flex-row">
            <Button variant="primary" onClick={() => navigate(`/employees/${employee.id}`)} icon={<Eye aria-hidden />}>
              View employee
            </Button>
            <Button onClick={resetWizard} icon={<UserPlus aria-hidden />}>
              Register another
            </Button>
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Register employee" description="Four short steps. Nothing is saved until you confirm on the last one." />
      <Panel className="p-5 sm:p-6">
        <StepIndicator current={step} />
        <div className="mt-6">
          {step === 0 && (
            <form onSubmit={submitDetails} noValidate className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-[200px_1fr]">
                <Field label="Employee ID" error={detailsForm.formState.errors.emp_code?.message} hint="For example FW-0042. Cannot be changed later.">
                  {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoFocus autoComplete="off" disabled={!!employee} {...detailsForm.register("emp_code")} />}
                </Field>
                <Field label="Full name" error={detailsForm.formState.errors.name?.message}>
                  {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="off" {...detailsForm.register("name")} />}
                </Field>
              </div>
              <Field
                label="Aadhaar number"
                optional
                error={detailsForm.formState.errors.aadhaar?.message}
                hint="Only if your organisation needs it. Stored as a keyed hash plus the last 4 digits; never shown in full."
              >
                {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} inputMode="numeric" autoComplete="off" placeholder="12 digits" {...detailsForm.register("aadhaar")} />}
              </Field>
              <div className="flex flex-col-reverse gap-2 pt-2 xs:flex-row xs:justify-between">
                <Button asChild variant="ghost">
                  <Link to="/employees">Cancel</Link>
                </Button>
                <Button type="submit" variant="primary" loading={checkingCode}>
                  Continue to photo
                </Button>
              </div>
            </form>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <p className="text-[13.5px] text-muted">
                Take a clear, front-facing photo with only {details?.name} in the frame, or upload one. It becomes the reference photo for face verification.
              </p>
              <CameraCapture
                key={cameraKey}
                onChange={(blob) => {
                  setPhoto(blob);
                  setCheck({ state: "idle" });
                  if (blob) setSkipFace(false);
                }}
                disabled={check.state === "checking"}
              />
              <div aria-live="polite">
                {check.state === "checking" && (
                  <p className="flex items-center gap-2 rounded-control border border-accent/30 bg-accent/10 px-3 py-2.5 text-[13px] text-accent-ink">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    Checking the photo for exactly one clear face…
                  </p>
                )}
                {check.state === "ok" && check.result && (
                  <div className="rounded-control border border-success/30 bg-success/10 px-3.5 py-3">
                    <p className="flex items-center gap-2 text-[13.5px] font-semibold text-success">
                      <ShieldCheck className="size-4" aria-hidden />
                      {check.result.message}
                    </p>
                    {check.result.warnings.map((w) => (
                      <p key={w} className="mt-1 pl-6 text-[13px] text-warning">
                        {w}
                      </p>
                    ))}
                  </div>
                )}
                {check.state === "failed" && (
                  <p role="alert" className="flex items-start gap-2 rounded-control border border-danger/35 bg-danger/10 px-3.5 py-3 text-[13.5px] text-danger">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {check.error} Retake or upload a different photo.
                  </p>
                )}
              </div>
              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
                <Button variant="ghost" onClick={() => setStep(0)} icon={<ArrowLeft aria-hidden />}>
                  Back
                </Button>
                <div className="flex flex-col gap-2 xs:flex-row">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setSkipFace(true);
                      setStep(2);
                    }}
                  >
                    Skip face for now
                  </Button>
                  {check.state === "ok" ? (
                    <Button variant="primary" onClick={() => setStep(2)}>
                      Continue
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={!photo} loading={check.state === "checking"} onClick={() => void runCheck()} icon={<ScanFace aria-hidden />}>
                      Check photo
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <form onSubmit={wantAccount ? submitAccount : (e) => (e.preventDefault(), setStep(3))} noValidate className="space-y-4">
              <Switch id="want-account" checked={wantAccount} onCheckedChange={setWantAccount} label={<span>Create a sign-in account so {details?.name} can punch in on their own phone</span>} />
              {wantAccount ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Username" className="sm:col-span-2" error={accountForm.formState.errors.username?.message} hint="Lowercase letters, digits, '.', '_' or '-'.">
                    {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="off" {...accountForm.register("username")} />}
                  </Field>
                  <Field label="Temporary password" error={accountForm.formState.errors.password?.message} hint={<PasswordMeter value={accountForm.watch("password")} />}>
                    {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...accountForm.register("password")} />}
                  </Field>
                  <Field label="Confirm password" error={accountForm.formState.errors.confirm?.message}>
                    {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...accountForm.register("confirm")} />}
                  </Field>
                  <p className="text-[12.5px] text-subtle sm:col-span-2">Share the password privately. They can change it on their Profile page.</p>
                </div>
              ) : (
                <p className="rounded-control bg-white/[0.04] px-3.5 py-3 text-[13px] text-muted ring-1 ring-inset ring-white/10">
                  Without an account, attendance is recorded at the punch station by an administrator. You can add an account later on the User accounts page.
                </p>
              )}
              <div className="flex flex-col-reverse gap-2 pt-2 xs:flex-row xs:justify-between">
                <Button variant="ghost" onClick={() => setStep(1)} icon={<ArrowLeft aria-hidden />}>
                  Back
                </Button>
                <Button type="submit" variant="primary" icon={<KeyRound aria-hidden />}>
                  Continue to review
                </Button>
              </div>
            </form>
          )}

          {step === 3 && details && (
            <div className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-[160px_1fr]">
                <div className="mx-auto w-40 overflow-hidden rounded-tile bg-[#03060f] ring-1 ring-inset ring-white/15 sm:mx-0">
                  {photoUrl && useFace ? (
                    <img src={photoUrl} alt={`Photo of ${details.name}`} className="aspect-[3/4] w-full object-cover" />
                  ) : (
                    <div className="flex aspect-[3/4] items-center justify-center px-3 text-center text-xs text-subtle">No photo</div>
                  )}
                </div>
                <dl className="divide-y divide-white/[0.07]">
                  {reviewRows.map((r) => (
                    <div key={r.label} className="flex flex-col gap-0.5 py-2.5 xs:flex-row xs:justify-between xs:gap-4">
                      <dt className="text-[13px] text-subtle">{r.label}</dt>
                      <dd className="text-[13.5px] font-medium text-ink xs:text-right">{r.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              {(saving || taskError || employee) && (
                <ul className="space-y-2 rounded-tile bg-white/[0.035] p-3.5 ring-1 ring-inset ring-white/10" aria-label="Saving progress" aria-live="polite">
                  {[
                    { key: "create", label: "Save employee record", state: tasks.create },
                    { key: "face", label: "Enroll face", state: useFace ? tasks.face : "skipped" },
                    { key: "account", label: "Create sign-in account", state: wantAccount ? tasks.account : "skipped" },
                  ].map((t) => (
                    <li key={t.key} className="flex items-center gap-2.5 text-[13.5px]">
                      {t.state === "done" ? (
                        <CheckCircle2 className="size-4 text-success" aria-hidden />
                      ) : t.state === "running" ? (
                        <Loader2 className="size-4 animate-spin text-accent-ink" aria-hidden />
                      ) : t.state === "failed" ? (
                        <CircleAlert className="size-4 text-danger" aria-hidden />
                      ) : (
                        <span className="size-4 rounded-full ring-1 ring-inset ring-white/25" aria-hidden />
                      )}
                      <span className={cn(t.state === "skipped" ? "text-subtle line-through" : "text-ink")}>{t.label}</span>
                    </li>
                  ))}
                </ul>
              )}
              {taskError && (
                <FormError
                  message={`${taskError.message} ${
                    taskError.task === "face"
                      ? "The employee record is saved. Retry, or go back and use a different photo."
                      : taskError.task === "account"
                        ? "The employee is saved. Go back to change the username, then retry."
                        : ""
                  }`}
                />
              )}

              <div className="flex flex-col-reverse gap-2 pt-1 xs:flex-row xs:justify-between">
                <Button variant="ghost" onClick={() => setStep(taskError?.task === "face" ? 1 : 2)} disabled={saving} icon={<ArrowLeft aria-hidden />}>
                  Back
                </Button>
                <Button variant="primary" loading={saving} onClick={() => void save()} icon={taskError ? <RotateCcw aria-hidden /> : <Check aria-hidden />}>
                  {taskError ? "Retry" : "Register employee"}
                </Button>
              </div>
              {taskError?.task === "face" && (
                <button type="button" className="text-[13px] text-accent-ink underline-offset-2 hover:underline" onClick={() => { setCameraKey((k) => k + 1); setPhoto(null); setCheck({ state: "idle" }); setTasks((t) => ({ ...t, face: "pending" })); setTaskError(null); setStep(1); }}>
                  Retake the photo
                </button>
              )}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
