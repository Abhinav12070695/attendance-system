import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck2, Search, UserRound, UserRoundSearch, Users, X } from "lucide-react";
import { apiGet, apiUpload, idempotencyHeader } from "../../lib/api";
import { formatDateTime, formatDuration, formatTime } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { CaptureResult, DayStatus, Employee, Paged, PunchResult } from "../../lib/types";
import { cn } from "../../lib/utils";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Avatar, EmptyState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { PunchFlow, PunchSuccess, SessionStatusBadge } from "../../components/attendance";
import { GroupPunchFlow } from "../../components/GroupCapture";
import { Segmented } from "../../components/ui/segmented";
import { useToast } from "../../components/Toast";

function EmployeePicker({ onSelect }: { onSelect: (e: Employee) => void }) {
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const debounced = useDebounced(term.trim(), 250);
  const boxRef = useRef<HTMLDivElement>(null);
  // Never show results for an older search term: a fast click could pick the wrong person.
  const settling = debounced !== term.trim();
  const query = useQuery({
    queryKey: ["employees", { search: debounced, status: "active", picker: true }],
    queryFn: () => apiGet<Paged<Employee>>("/employees", { search: debounced, status: "active", page_size: 8 }),
    enabled: open,
  });
  const items = !settling && !query.isFetching ? (query.data?.items ?? []) : [];

  useEffect(() => setHighlight(0), [debounced]);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const choose = (e: Employee) => {
    setTerm("");
    setOpen(false);
    onSelect(e);
  };

  return (
    <div ref={boxRef} className="relative scroll-mt-24">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-subtle" aria-hidden />
      <input
        role="combobox"
        aria-expanded={open}
        aria-controls="employee-options"
        aria-activedescendant={open && items[highlight] ? `employee-option-${items[highlight].id}` : undefined}
        aria-autocomplete="list"
        aria-label="Find employee"
        placeholder="Employee ID or name"
        className="field h-12 w-full rounded-control pl-11 pr-3 text-base text-ink placeholder:text-subtle"
        value={term}
        onFocus={() => {
          setOpen(true);
          // On short screens move the field up so the result list has room above the keyboard.
          if (window.innerHeight < 800) boxRef.current?.scrollIntoView({ block: "start" });
        }}
        onChange={(e) => {
          setTerm(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, Math.max(items.length - 1, 0)));
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          }
          if (e.key === "Enter" && items[highlight]) {
            e.preventDefault();
            choose(items[highlight]);
          }
        }}
      />
      {open && (
        <ul
          id="employee-options"
          role="listbox"
          className="glass-strong absolute z-20 mt-2 max-h-[min(20rem,45dvh)] w-full overflow-auto overscroll-contain rounded-tile p-1.5"
        >
          {query.isPending || settling || query.isFetching ? (
            <li className="px-3 py-2.5 text-sm text-muted">Searching…</li>
          ) : query.isError ? (
            <li className="px-3 py-2.5 text-sm text-danger">{query.error.message}</li>
          ) : items.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-muted">No active employees match.</li>
          ) : (
            items.map((e, i) => (
              <li
                key={e.id}
                id={`employee-option-${e.id}`}
                role="option"
                aria-selected={i === highlight}
                onMouseEnter={() => setHighlight(i)}
                onClick={() => choose(e)}
                className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 coarse:py-3", i === highlight && "bg-white/[0.08]")}
              >
                <Avatar name={e.name} photoPath={e.has_photo ? `/employees/${e.id}/photo` : null} version={e.updated_at} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{e.name}</span>
                  <span className="block text-xs text-muted">{e.emp_code}</span>
                </span>
                {!e.has_face && <Badge tone="warning">No face</Badge>}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

type StationMode = "single" | "group";

export function PunchStationPage() {
  const [params, setParams] = useSearchParams();
  const mode: StationMode = params.get("mode") === "group" ? "group" : "single";
  const queryClient = useQueryClient();
  const toast = useToast();

  const setMode = (next: StationMode) => setParams(next === "group" ? { mode: "group" } : {});

  const onGroupRecorded = (result: CaptureResult) => {
    const n = result.summary.recorded;
    if (n > 0) {
      toast.success(`${result.action === "punch_in" ? "Punch-in" : "Punch-out"} recorded for ${n} ${n === 1 ? "employee" : "employees"}.`);
      void queryClient.invalidateQueries({ queryKey: ["employee-status"] });
      void queryClient.invalidateQueries({ queryKey: ["attendance"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Punch station"
        description={
          mode === "group"
            ? "Group photo: everyone in the frame is identified by the server and punched individually."
            : "For a shared device: choose the employee, take their photo, and the server verifies the face before recording."
        }
      />
      <Segmented
        label="Camera mode"
        value={mode}
        onChange={setMode}
        size="lg"
        className="mb-4"
        options={[
          { value: "single", label: "One person", icon: <UserRound aria-hidden />, description: "Choose the employee, then verify their face" },
          { value: "group", label: "Group", icon: <Users aria-hidden />, description: "Identify everyone in one photo" },
        ]}
      />
      {mode === "group" ? (
        <Panel>
          <PanelHeader
            title="Group punch"
            description="Everyone should face the camera, fully inside the frame. People who are not registered are reported and never recorded."
          />
          <div className="p-5 pt-4">
            <GroupPunchFlow onRecorded={onGroupRecorded} />
          </div>
        </Panel>
      ) : (
        <SinglePunch />
      )}
    </div>
  );
}

function SinglePunch() {
  const [params, setParams] = useSearchParams();
  const employeeId = params.get("employee");
  const queryClient = useQueryClient();
  const toast = useToast();
  const [done, setDone] = useState<PunchResult | null>(null);

  const status = useQuery({
    queryKey: ["employee-status", employeeId],
    queryFn: () => apiGet<DayStatus>(`/attendance/employee/${employeeId}/status`),
    enabled: !!employeeId,
    staleTime: 0,
  });
  const s = status.data;

  const select = (e: Employee | null) => {
    setDone(null);
    setParams(e ? { employee: e.id } : {});
  };

  const onDone = (result: PunchResult) => {
    setDone(result);
    toast.success(`${result.attendance.employee_name}: ${result.action === "punch_in" ? "punch-in" : "punch-out"} recorded.`);
    void queryClient.invalidateQueries({ queryKey: ["employee-status", employeeId] });
    void queryClient.invalidateQueries({ queryKey: ["attendance"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  return (
    <>
      {/* Above the next panel: glass surfaces create stacking contexts, and the result list overlaps it. */}
      <Panel className="relative z-10">
        <PanelHeader title="Employee" />
        <div className="p-5 pt-3">
          {!employeeId ? (
            <EmployeePicker onSelect={select} />
          ) : status.isPending ? (
            <Skeleton className="h-16" />
          ) : status.isError ? (
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-danger">{status.error.message}</p>
              <Button size="sm" onClick={() => select(null)}>
                Choose another
              </Button>
            </div>
          ) : s ? (
            <div className="flex items-center gap-3 rounded-tile bg-white/[0.045] p-3 ring-1 ring-inset ring-white/[0.08]">
              <Avatar name={s.employee.name} photoPath={s.employee.has_photo ? `/employees/${s.employee.id}/photo` : null} version={s.employee.updated_at} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold text-ink">{s.employee.name}</p>
                <p className="text-[13px] text-muted">{s.employee.emp_code}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                  {s.open_session ? (
                    <>
                      <SessionStatusBadge session={s.open_session} /> since {formatDateTime(s.open_session.punch_in_at)}
                    </>
                  ) : s.state === "completed" ? (
                    <Badge tone="success">Done for today</Badge>
                  ) : (
                    <span>{s.message}</span>
                  )}
                </div>
              </div>
              <Button variant="ghost" size="icon-sm" onClick={() => select(null)} aria-label="Choose a different employee">
                <X aria-hidden />
              </Button>
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel className="mt-4">
        {done ? (
          <div className="p-5">
            <PunchSuccess result={done}>
              <Button variant="primary" onClick={() => select(null)} icon={<UserRoundSearch aria-hidden />}>
                Next employee
              </Button>
            </PunchSuccess>
          </div>
        ) : !employeeId ? (
          <EmptyState icon={<UserRoundSearch aria-hidden />} title="Choose an employee to begin" description="Search by employee ID or name above." />
        ) : s && s.next_action ? (
          <>
            <PanelHeader title={s.next_action === "punch_in" ? "Punch in" : "Punch out"} description="Only the employee should be in the frame." />
            <div className="p-5 pt-4">
              <PunchFlow
                key={`${employeeId}-${s.next_action}`}
                action={s.next_action}
                onSubmit={(image, key) =>
                  apiUpload<PunchResult>("/attendance/punch", { employee_id: employeeId, action: s.next_action! }, image, idempotencyHeader(key))
                }
                onDone={onDone}
              />
            </div>
          </>
        ) : s ? (
          <EmptyState
            icon={<CalendarCheck2 aria-hidden />}
            title={s.state === "completed" ? "Attendance for today is complete" : "No punch is possible"}
            description={
              s.state === "completed" && s.today_session
                ? `In at ${formatTime(s.today_session.punch_in_at)}, out at ${formatTime(s.today_session.punch_out_at)} (${formatDuration(s.today_session.duration_minutes)}).`
                : s.message
            }
            action={
              !s.employee.has_face ? (
                <Button asChild variant="primary">
                  <Link to={`/employees/${s.employee.id}`}>Register face</Link>
                </Button>
              ) : (
                <Button onClick={() => select(null)}>Choose another employee</Button>
              )
            }
          />
        ) : (
          <Skeleton className="m-5 h-72" />
        )}
      </Panel>
    </>
  );
}
