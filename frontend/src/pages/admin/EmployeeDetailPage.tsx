import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarSearch, CircleAlert, Loader2, Pencil, Power, ScanFace, ShieldCheck, Trash2 } from "lucide-react";
import { ApiError, apiDelete, apiGet, apiUpload } from "../../lib/api";
import { formatDate, formatDateTime, formatDay, formatDuration, formatTime } from "../../lib/format";
import type { Attendance, DayStatus, Employee, FaceCheck, Paged } from "../../lib/types";
import { Button } from "../../components/ui/button";
import { ConfirmDialog, Dialog } from "../../components/ui/dialog";
import { Avatar, EmptyState, ErrorState, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { MobileList, Pagination, Table, Td, Th, Tr } from "../../components/ui/table";
import { CameraCapture } from "../../components/CameraCapture";
import { LateBadge, SessionStatusBadge } from "../../components/attendance";
import { useToast } from "../../components/Toast";
import { EmployeeEditDialog, StatusToggleDialog } from "./employee-dialogs";
import { FaceBadge, StatusBadge } from "./EmployeesPage";

function FaceDialog({ employee, open, onOpenChange }: { employee: Employee; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [check, setCheck] = useState<{ state: "idle" | "checking" | "ok" | "failed"; result?: FaceCheck; error?: string }>({ state: "idle" });
  const save = useMutation({
    mutationFn: (image: Blob) => apiUpload<Employee>(`/employees/${employee.id}/face`, {}, image),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["employee", employee.id] });
      void queryClient.invalidateQueries({ queryKey: ["employees"] });
      void queryClient.invalidateQueries({ queryKey: ["employee-status", employee.id] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(`Face ${employee.has_face ? "re-registered" : "registered"} for ${employee.name}.`);
      onOpenChange(false);
    },
  });

  const runCheck = async () => {
    if (!photo) return;
    setCheck({ state: "checking" });
    try {
      setCheck({ state: "ok", result: await apiUpload<FaceCheck>("/employees/face-check", {}, photo) });
    } catch (err) {
      setCheck({ state: "failed", error: err instanceof ApiError ? err.message : "The photo could not be checked." });
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={employee.has_face ? "Re-register face" : "Register face"}
      description={
        employee.has_face
          ? "The new photo replaces the current reference photo and face data. Past attendance is not affected."
          : "Take a clear, front-facing photo with only this person in the frame."
      }
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          {check.state === "ok" ? (
            <Button variant="primary" loading={save.isPending} onClick={() => photo && save.mutate(photo)} icon={<ShieldCheck aria-hidden />}>
              {employee.has_face ? "Replace face data" : "Register face"}
            </Button>
          ) : (
            <Button variant="primary" disabled={!photo} loading={check.state === "checking"} onClick={() => void runCheck()} icon={<ScanFace aria-hidden />}>
              Check photo
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <CameraCapture
          onChange={(blob) => {
            setPhoto(blob);
            setCheck({ state: "idle" });
            save.reset();
          }}
          disabled={check.state === "checking" || save.isPending}
        />
        <div aria-live="polite">
          {check.state === "checking" && (
            <p className="flex items-center gap-2 text-[13px] text-accent-ink">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Checking for exactly one clear face…
            </p>
          )}
          {check.state === "ok" && check.result && (
            <div className="rounded-control border border-success/30 bg-success/10 px-3 py-2.5 text-[13px]">
              <p className="font-semibold text-success">{check.result.message}</p>
              {check.result.warnings.map((w) => (
                <p key={w} className="mt-1 text-warning">
                  {w}
                </p>
              ))}
            </div>
          )}
          {(check.state === "failed" || save.isError) && (
            <p role="alert" className="flex items-start gap-2 rounded-control border border-danger/35 bg-danger/10 px-3 py-2.5 text-[13px] text-danger">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {check.state === "failed" ? check.error : (save.error as Error).message}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5 xs:flex-row xs:items-center xs:justify-between xs:gap-4">
      <dt className="text-[13px] text-subtle">{label}</dt>
      <dd className="text-[13.5px] font-medium text-ink xs:text-right">{children}</dd>
    </div>
  );
}

function TodayStatus({ employeeId }: { employeeId: string }) {
  const status = useQuery({
    queryKey: ["employee-status", employeeId],
    queryFn: () => apiGet<DayStatus>(`/attendance/employee/${employeeId}/status`),
    staleTime: 0,
  });
  if (status.isPending) return <Skeleton className="m-5 h-16" />;
  if (status.isError) return <p className="p-5 text-sm text-muted">{status.error.message}</p>;
  const s = status.data;
  const session = s.open_session ?? s.today_session;
  return (
    <div className="p-5 pt-3">
      <p className="text-[13.5px] text-muted">{s.message}</p>
      {session && (
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          {[
            { label: "In", value: formatTime(session.punch_in_at) },
            { label: "Out", value: session.punch_out_at ? formatTime(session.punch_out_at) : "—" },
            { label: "Worked", value: formatDuration(session.duration_minutes) },
          ].map((t) => (
            <div key={t.label} className="rounded-tile bg-white/[0.045] px-2 py-2.5 ring-1 ring-inset ring-white/[0.08]">
              <p className="text-2xs font-semibold text-subtle">{t.label}</p>
              <p className="mt-0.5 text-[15px] font-semibold">{t.value}</p>
            </div>
          ))}
        </div>
      )}
      {s.next_action && (
        <Button asChild size="sm" className="mt-4">
          <Link to={`/attendance/station?employee=${employeeId}`}>
            <ScanFace aria-hidden />
            {s.next_action === "punch_in" ? "Punch in at station" : "Punch out at station"}
          </Link>
        </Button>
      )}
    </div>
  );
}

function History({ employeeId }: { employeeId: string }) {
  const [page, setPage] = useState(1);
  const history = useQuery({
    queryKey: ["attendance", { employee_id: employeeId, page }],
    queryFn: () => apiGet<Paged<Attendance>>("/attendance", { employee_id: employeeId, page, page_size: 10 }),
    placeholderData: keepPreviousData,
  });
  const rows = history.data?.items ?? [];
  return (
    <Panel>
      <PanelHeader title="Attendance history" description="Kept even if the employee is deactivated or their face data is removed." />
      <div className="mt-3 border-t border-white/10">
        {history.isPending ? (
          <div className="space-y-2 p-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : history.isError ? (
          <ErrorState message={history.error.message} onRetry={() => void history.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState icon={<CalendarSearch aria-hidden />} title="No attendance recorded" description="Sessions appear here after the first punch-in." />
        ) : (
          <>
            <Table label="Attendance history" className="hidden md:block">
              <thead>
                <tr>
                  <Th>Date</Th>
                  <Th>Punch in</Th>
                  <Th>Punch out</Th>
                  <Th>Duration</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Tr key={r.id}>
                    <Td className="font-medium">{formatDay(r.punch_date)}</Td>
                    <Td>
                      {formatTime(r.punch_in_at)} <LateBadge minutes={r.late_minutes} />
                    </Td>
                    <Td>{formatTime(r.punch_out_at)}</Td>
                    <Td>{formatDuration(r.duration_minutes)}</Td>
                    <Td>
                      <SessionStatusBadge session={r} />
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <MobileList label="Attendance history">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{formatDay(r.punch_date)}</p>
                    <p className="text-xs text-muted">
                      {formatTime(r.punch_in_at)} – {r.punch_out_at ? formatTime(r.punch_out_at) : "…"}, {formatDuration(r.duration_minutes)}
                    </p>
                  </div>
                  <SessionStatusBadge session={r} />
                </li>
              ))}
            </MobileList>
          </>
        )}
      </div>
      {history.data && history.data.total > 0 && <Pagination page={page} pageSize={10} total={history.data.total} onPage={setPage} noun="sessions" />}
    </Panel>
  );
}

export function EmployeeDetailPage() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [face, setFace] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [erasing, setErasing] = useState(false);
  const employee = useQuery({ queryKey: ["employee", id], queryFn: () => apiGet<Employee>(`/employees/${id}`) });

  const erase = useMutation({
    mutationFn: () => apiDelete<Employee>(`/employees/${id}/face`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["employee", id] });
      void queryClient.invalidateQueries({ queryKey: ["employees"] });
      void queryClient.invalidateQueries({ queryKey: ["employee-status", id] });
      toast.success("Face data and photo removed.");
      setErasing(false);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (employee.isPending)
    return (
      <div className="space-y-4">
        <Skeleton className="h-36 rounded-panel" />
        <Skeleton className="h-64 rounded-panel" />
      </div>
    );
  if (employee.isError)
    return (
      <Panel>
        <ErrorState message={employee.error.message} onRetry={() => void employee.refetch()} />
        <div className="pb-6 text-center">
          <Link to="/employees" className="text-[13px] text-accent-ink hover:underline">
            Back to employees
          </Link>
        </div>
      </Panel>
    );

  const e = employee.data;
  return (
    <div className="space-y-4">
      <Panel className="p-5 sm:p-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-center">
          <Avatar name={e.name} photoPath={e.has_photo ? `/employees/${e.id}/photo` : null} version={e.updated_at} size="xl" className="self-center md:self-auto" />
          <div className="min-w-0 flex-1 text-center md:text-left">
            <h1 className="truncate text-2xl font-bold tracking-tight">{e.name}</h1>
            <p className="mt-0.5 text-[13.5px] text-muted">{e.emp_code}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5 md:justify-start">
              <StatusBadge status={e.status} />
              <FaceBadge employee={e} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 xs:grid-cols-2 md:flex md:flex-wrap md:justify-end">
            <Button onClick={() => setEditing(true)} icon={<Pencil aria-hidden />}>
              Edit
            </Button>
            <Button variant={e.has_face ? "secondary" : "primary"} onClick={() => setFace(true)} icon={<ScanFace aria-hidden />}>
              {e.has_face ? "Re-register face" : "Register face"}
            </Button>
            {e.has_face && (
              <Button variant="ghost" onClick={() => setErasing(true)} icon={<Trash2 aria-hidden />}>
                Remove face data
              </Button>
            )}
            <Button variant={e.status === "active" ? "danger" : "success"} onClick={() => setToggling(true)} icon={<Power aria-hidden />}>
              {e.status === "active" ? "Deactivate" : "Reactivate"}
            </Button>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Details" />
          <dl className="divide-y divide-white/[0.07] px-5 pb-3 pt-1">
            <Detail label="Aadhaar">{e.aadhaar_masked ?? "Not on file"}</Detail>
            <Detail label="Sign-in account">
              {e.account ? (
                <>
                  {e.account.username}
                  {!e.account.is_active && <span className="text-subtle"> (inactive)</span>}
                </>
              ) : (
                <Link to="/users" className="text-accent-ink hover:underline">
                  None. Create one
                </Link>
              )}
            </Detail>
            <Detail label="Face registered">{e.face_registered_at ? formatDateTime(e.face_registered_at) : "Not registered"}</Detail>
            <Detail label="Registered on">{formatDate(e.created_at)}</Detail>
            {e.deactivated_at && <Detail label="Deactivated on">{formatDate(e.deactivated_at)}</Detail>}
          </dl>
        </Panel>
        <Panel>
          <PanelHeader title="Today" description="Current attendance state" />
          <TodayStatus employeeId={e.id} />
        </Panel>
      </div>

      <History employeeId={e.id} />

      <div>
        <Button asChild variant="ghost" size="sm">
          <Link to="/employees">
            <ArrowLeft aria-hidden />
            All employees
          </Link>
        </Button>
      </div>

      <EmployeeEditDialog employee={e} open={editing} onOpenChange={setEditing} />
      {face && <FaceDialog employee={e} open={face} onOpenChange={setFace} />}
      <StatusToggleDialog employee={e} open={toggling} onOpenChange={setToggling} />
      <ConfirmDialog
        open={erasing}
        onOpenChange={setErasing}
        title="Remove face data?"
        description="The reference photo and face data are deleted permanently. Attendance history is kept. The employee cannot punch in until a face is registered again."
        confirmLabel="Remove face data"
        loading={erase.isPending}
        onConfirm={() => erase.mutate()}
      />
    </div>
  );
}
