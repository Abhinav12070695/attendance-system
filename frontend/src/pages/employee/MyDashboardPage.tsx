import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck2, CalendarX2, Clock3, History, LogIn, LogOut, Timer, TriangleAlert } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { apiGet } from "../../lib/api";
import { clockParts, currentMonthInAppZone, formatDay, formatDuration, formatHours, formatMonth, formatTime, formatWeekday, greeting } from "../../lib/format";
import { useNow } from "../../lib/hooks";
import type { Attendance, MonthSummary, Paged } from "../../lib/types";
import { Avatar, EmptyState, Skeleton } from "../../components/ui/misc";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { LateBadge, SessionStatusBadge, ShiftDial, TimeTile } from "../../components/attendance";
import { StatusProblem, scheduledMinutes, useMyStatus } from "./shared";

function stateBadge(state: string) {
  switch (state) {
    case "on_shift":
      return <Badge tone="warning" dot>Checked in</Badge>;
    case "completed":
      return <Badge tone="success" dot>Day complete</Badge>;
    case "incomplete":
      return <Badge tone="danger" dot>Missing punch-out</Badge>;
    default:
      return <Badge tone="neutral" dot>Not checked in</Badge>;
  }
}

function MonthPanel() {
  const month = currentMonthInAppZone();
  const summary = useQuery({ queryKey: ["me", "summary", month], queryFn: () => apiGet<MonthSummary>("/me/attendance/summary", { month }) });
  const s = summary.data;
  const items = s
    ? [
        { label: "Present", value: `${s.present_days}`, sub: `of ${s.working_days} working days`, icon: <CalendarCheck2 aria-hidden /> },
        { label: "Absent", value: `${s.absent_days}`, sub: "working days with no punch", icon: <CalendarX2 aria-hidden /> },
        { label: "Hours worked", value: formatHours(s.total_minutes), sub: s.average_minutes ? `${formatDuration(s.average_minutes)} a day on average` : "No completed days yet", icon: <Timer aria-hidden /> },
        s.late_days !== null
          ? { label: "Late arrivals", value: `${s.late_days}`, sub: "after start time and grace", icon: <Clock3 aria-hidden /> }
          : { label: "Incomplete", value: `${s.incomplete_days}`, sub: "days without a punch-out", icon: <TriangleAlert aria-hidden /> },
      ]
    : [];
  return (
    <Panel>
      <PanelHeader title={formatMonth(month)} description="This month so far" />
      <div className="grid grid-cols-2 gap-2.5 p-4 pt-3">
        {summary.isPending
          ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[84px] rounded-tile" />)
          : summary.isError
            ? <p className="col-span-2 py-6 text-center text-sm text-muted">{summary.error.message}</p>
            : items.map((item) => <TimeTile key={item.label} label={item.label} value={item.value} sub={item.sub} icon={item.icon} />)}
      </div>
    </Panel>
  );
}

function RecentPanel() {
  const recent = useQuery({ queryKey: ["me", "history", "recent"], queryFn: () => apiGet<Paged<Attendance>>("/me/attendance", { page_size: 6 }) });
  return (
    <Panel>
      <PanelHeader
        title="Recent attendance"
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link to="/attendance/history">
              <History aria-hidden />
              Full history
            </Link>
          </Button>
        }
      />
      <div className="px-2 pb-2 pt-1">
        {recent.isPending ? (
          <div className="space-y-2 p-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : recent.isError ? (
          <p className="py-8 text-center text-sm text-muted">{recent.error.message}</p>
        ) : recent.data.items.length === 0 ? (
          <EmptyState icon={<History aria-hidden />} title="No attendance yet" description="Your punches will appear here." />
        ) : (
          <ul className="divide-y divide-white/[0.07]">
            {recent.data.items.map((row) => (
              <li key={row.id} className="flex items-center gap-3 px-3 py-3">
                <div className="w-11 shrink-0 text-center">
                  <p className="text-2xs font-semibold text-subtle">{formatWeekday(row.punch_date)}</p>
                  <p className="text-lg font-semibold leading-tight">{row.punch_date.slice(8)}</p>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-ink">
                    {formatTime(row.punch_in_at)} – {row.punch_out_at ? formatTime(row.punch_out_at) : "…"}
                  </p>
                  <p className="text-xs text-muted">
                    {formatDay(row.punch_date)} <LateBadge minutes={row.late_minutes} />
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <SessionStatusBadge session={row} />
                  <span className="text-xs text-muted">{formatDuration(row.duration_minutes)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

export function MyDashboardPage() {
  const { user } = useAuth();
  const now = useNow(1000);
  const status = useMyStatus();
  const clock = clockParts(now);

  if (status.isError) return <StatusProblem error={status.error} onRetry={() => void status.refetch()} />;

  const s = status.data;
  const session = s?.open_session ?? s?.today_session ?? null;
  const firstName = (user?.full_name ?? "").split(" ")[0];

  return (
    <div className="space-y-4">
      <Panel className="overflow-hidden">
        <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[1fr_auto] lg:items-center">
          <div className="order-2 min-w-0 lg:order-1">
            <div className="flex items-center gap-3">
              <Avatar name={user?.full_name ?? ""} photoPath={user?.employee ? `/employees/${user.employee.id}/photo` : null} size="lg" />
              <div className="min-w-0">
                <p className="text-[13px] text-muted">{greeting(now)},</p>
                <h1 className="truncate text-2xl font-bold tracking-tight">{firstName || user?.full_name}</h1>
                <p className="text-xs text-subtle">
                  {user?.employee?.emp_code}
                  {s && !s.working_day && (s.holiday_name ? `, ${s.holiday_name}` : ", non-working day")}
                </p>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {s ? stateBadge(s.state) : <Skeleton className="h-6 w-28 rounded-full" />}
              {s?.work_start && (
                <span className="text-xs text-muted">
                  Hours {s.work_start}
                  {s.work_end ? `–${s.work_end}` : ""}
                </span>
              )}
            </div>
            <p className="mt-2 max-w-md text-[13.5px] text-muted">{s?.message ?? "Loading today's status…"}</p>

            <div className="mt-5">
              {s?.next_action ? (
                <Button asChild variant="primary" size="lg" className="w-full xs:w-auto">
                  <Link to="/attendance/mark">
                    {s.next_action === "punch_in" ? <LogIn aria-hidden /> : <LogOut aria-hidden />}
                    {s.next_action === "punch_in" ? "Punch in now" : "Punch out now"}
                  </Link>
                </Button>
              ) : s ? (
                <Button asChild size="lg" className="w-full xs:w-auto">
                  <Link to="/attendance/history">
                    <History aria-hidden />
                    View my history
                  </Link>
                </Button>
              ) : (
                <Skeleton className="h-12 w-44" />
              )}
            </div>

            <div className="mt-6 grid grid-cols-3 gap-2 sm:gap-2.5">
              <TimeTile compact label="In" value={session ? formatTime(session.punch_in_at) : "—"} sub={session ? <LateBadge minutes={session.late_minutes} /> : "Not yet"} icon={<LogIn aria-hidden />} />
              <TimeTile compact label="Out" value={session?.punch_out_at ? formatTime(session.punch_out_at) : "—"} sub={session?.status === "open" ? "On shift" : session?.status === "incomplete" ? "Missing" : " "} icon={<LogOut aria-hidden />} />
              <TimeTile
                compact
                label="Worked"
                value={
                  session?.duration_minutes != null
                    ? formatDuration(session.duration_minutes)
                    : session?.status === "open"
                      ? formatDuration(Math.max(0, Math.floor((now.getTime() - new Date(session.punch_in_at).getTime()) / 60000)))
                      : "—"
                }
                sub={session?.status === "open" ? "so far" : " "}
                icon={<Timer aria-hidden />}
              />
            </div>
          </div>

          <div className="order-1 flex justify-center lg:order-2 lg:pr-4">
            <ShiftDial
              now={now}
              punchInAt={session?.punch_in_at ?? null}
              punchOutAt={session?.punch_out_at ?? null}
              scheduledMinutes={scheduledMinutes(s?.work_start ?? null, s?.work_end ?? null)}
              size={232}
            >
              <span className="text-[13px] text-muted">{clock.date.split(",")[0]}</span>
              <span className="mt-1 text-[46px] font-extralight leading-none tracking-tight">{clock.time}</span>
              <span className="mt-1.5 text-xs font-semibold text-subtle">{clock.period}</span>
            </ShiftDial>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <MonthPanel />
        <RecentPanel />
      </div>
    </div>
  );
}
