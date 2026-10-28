import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import {
  Activity,
  CalendarClock,
  CalendarOff,
  ClipboardList,
  Clock3,
  LogIn,
  LogOut,
  PencilLine,
  RefreshCw,
  ScanFace,
  TriangleAlert,
  UserPlus,
  Users,
  UserRoundCheck,
  UserRoundX,
} from "lucide-react";
import { apiGet } from "../../lib/api";
import { useMediaQuery } from "../../lib/hooks";
import { formatDay, formatWeekday, formatWhen, todayInAppZone } from "../../lib/format";
import type { ActivityItem, DashboardSummary, TrendDay } from "../../lib/types";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";

function Stat({
  label,
  value,
  detail,
  icon,
  tone = "accent",
}: {
  label: string;
  value: string;
  detail: string;
  icon: ReactNode;
  tone?: "accent" | "success" | "warning" | "danger" | "violet";
}) {
  const tones = {
    accent: "from-accent/30 to-accent/5 text-accent-ink",
    violet: "from-accent-violet/30 to-accent-violet/5 text-[#c4b2ff]",
    success: "from-success/25 to-success/5 text-success",
    warning: "from-warning/25 to-warning/5 text-warning",
    danger: "from-danger/25 to-danger/5 text-danger",
  };
  return (
    <Panel className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] font-semibold text-muted">{label}</p>
        <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-gradient-to-br ring-1 ring-inset ring-white/10 [&_svg]:size-[18px]", tones[tone])}>
          {icon}
        </span>
      </div>
      <p className="mt-1 text-[30px] font-semibold leading-none tracking-tight text-ink">{value}</p>
      <p className="mt-2 text-[12.5px] text-muted">{detail}</p>
    </Panel>
  );
}

function TrendTooltip({ active, payload }: { active?: boolean; payload?: { payload: TrendDay }[] }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="glass-strong rounded-lg px-3 py-2 text-xs">
      <p className="font-semibold text-ink">{formatDay(d.date)}</p>
      {d.working_day ? (
        <>
          <p className="mt-1 text-muted">
            Present {d.present} of {d.expected}
            {d.rate !== null ? ` (${d.rate}%)` : ""}
          </p>
          {d.late !== null && <p className="text-muted">Late {d.late}</p>}
        </>
      ) : (
        <p className="mt-1 text-muted">Non-working day{d.present ? `, ${d.present} worked` : ""}</p>
      )}
    </div>
  );
}

function TrendChart({ trend }: { trend: TrendDay[] }) {
  const narrow = useMediaQuery("(max-width: 560px)");
  // Narrow screens: day numbers only, so the seven labels never overlap.
  const data = trend.map((d) => ({
    ...d,
    label: narrow ? String(Number(d.date.slice(8))) : `${formatWeekday(d.date)} ${Number(d.date.slice(8))}`,
    gap: Math.max(d.expected - d.present, 0),
  }));
  return (
    <div className="h-[240px] w-full px-2 pb-3 pt-4 sm:h-[260px]" role="img" aria-label={`Attendance for the last 7 days: ${trend.map((d) => `${formatDay(d.date)} ${d.present} present`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 12, bottom: 0, left: -18 }} barCategoryGap="28%">
          <defs>
            <linearGradient id="bar-present" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#7d9dff" />
              <stop offset="1" stopColor="#7a55f0" stopOpacity={0.85} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="rgb(255 255 255 / 0.07)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "rgb(156 168 194)", fontSize: 12 }} interval={0} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: "rgb(156 168 194)", fontSize: 12 }} />
          <ChartTooltip cursor={{ fill: "rgb(255 255 255 / 0.04)" }} content={<TrendTooltip />} />
          <Bar dataKey="present" stackId="a" fill="url(#bar-present)" radius={[0, 0, 4, 4]} name="Present" isAnimationActive={false} />
          <Bar dataKey="gap" stackId="a" fill="rgb(255 255 255 / 0.09)" radius={[6, 6, 0, 0]} name="Not present" isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

const EVENT = {
  punch_in: { label: "Punched in", icon: LogIn, className: "text-accent-ink bg-accent/15" },
  punch_out: { label: "Punched out", icon: LogOut, className: "text-success bg-success/15" },
  incomplete: { label: "Missed punch-out", icon: TriangleAlert, className: "text-danger bg-danger/15" },
  corrected: { label: "Corrected", icon: PencilLine, className: "text-[#c4b2ff] bg-accent-violet/15" },
} as const;

function ActivityFeed({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) {
    return <EmptyState icon={<Activity aria-hidden />} title="No activity yet" description="Punches appear here as they happen." />;
  }
  return (
    <ul className="space-y-1 px-2 pb-3">
      {items.map((item) => {
        const e = EVENT[item.event];
        return (
          <li key={`${item.attendance_id}-${item.event}`}>
            <Link to={`/employees/${item.employee_id}`} className="flex items-center gap-3 rounded-control px-3 py-2.5 transition-colors hover:bg-white/[0.05]">
              <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", e.className)}>
                <e.icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-ink">{item.employee_name}</span>
                <span className="block truncate text-xs text-muted">
                  {e.label}, {item.emp_code}
                </span>
              </span>
              <span className="shrink-0 text-right text-xs text-subtle">
                {formatWhen(item.at)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function QuickActions() {
  const actions = [
    { to: "/employees/new", label: "Register employee", icon: UserPlus },
    { to: "/attendance/station", label: "Open punch station", icon: ScanFace },
    { to: "/attendance", label: "Attendance records", icon: ClipboardList },
    { to: "/employees", label: "Manage employees", icon: Users },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 p-4 pt-3">
      {actions.map((a) => (
        <Link
          key={a.to}
          to={a.to}
          className="group flex min-h-[72px] flex-col justify-between gap-2 rounded-tile bg-white/[0.045] p-3 ring-1 ring-inset ring-white/[0.08] transition-colors hover:bg-white/[0.08] hover:ring-white/15"
        >
          <a.icon className="size-[18px] text-accent-ink" aria-hidden />
          <span className="text-[13px] font-semibold leading-tight text-ink">{a.label}</span>
        </Link>
      ))}
    </div>
  );
}

function Coverage({ s }: { s: DashboardSummary }) {
  const pct = s.active_employees ? Math.round((100 * s.active_with_face) / s.active_employees) : 0;
  return (
    <div className="space-y-3 p-5 pt-3">
      <div className="flex items-center justify-between text-[13px]">
        <span className="text-muted">Active</span>
        <span className="font-semibold">{s.active_employees}</span>
      </div>
      <div className="flex items-center justify-between text-[13px]">
        <span className="text-muted">Inactive</span>
        <span className="font-semibold">{s.inactive_employees}</span>
      </div>
      <div>
        <div className="flex items-center justify-between text-[13px]">
          <span className="text-muted">Face registered</span>
          <span className="font-semibold">
            {s.active_with_face} of {s.active_employees}
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Active employees with a registered face">
          <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-violet" style={{ width: `${pct}%` }} />
        </div>
        {s.active_with_face < s.active_employees && (
          <p className="mt-2 text-xs text-warning">
            {s.active_employees - s.active_with_face} active {s.active_employees - s.active_with_face === 1 ? "employee cannot" : "employees cannot"} punch until a face is registered.
          </p>
        )}
      </div>
    </div>
  );
}

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const today = todayInAppZone();
  const date = params.get("date") || today;
  const isToday = date === today;
  const summary = useQuery({
    queryKey: ["dashboard", date],
    queryFn: () => apiGet<DashboardSummary>("/dashboard/summary", { date: isToday ? undefined : date }),
    refetchInterval: isToday ? 30_000 : false,
    staleTime: 0,
  });
  const s = summary.data;

  const stats = s
    ? [
        {
          label: "Present",
          value: `${s.present}`,
          detail: s.day_state === "non_working" || s.day_state === "holiday" ? "Non-working day" : `of ${s.expected} expected${s.attendance_rate !== null ? `, ${s.attendance_rate}%` : ""}`,
          icon: <UserRoundCheck aria-hidden />,
          tone: "accent" as const,
        },
        isToday
          ? { label: "Checked in now", value: `${s.checked_in_now ?? 0}`, detail: `${s.completed} finished their shift`, icon: <Clock3 aria-hidden />, tone: "violet" as const }
          : { label: "Completed", value: `${s.completed}`, detail: `${s.incomplete} without a punch-out`, icon: <Clock3 aria-hidden />, tone: "violet" as const },
        s.absent !== null
          ? { label: "Absent", value: `${s.absent}`, detail: "Expected but did not punch in", icon: <UserRoundX aria-hidden />, tone: "danger" as const }
          : s.not_yet_in !== null
            ? { label: "Not yet in", value: `${s.not_yet_in}`, detail: "Day in progress, not counted as absent", icon: <CalendarClock aria-hidden />, tone: "warning" as const }
            : { label: "Absent", value: "—", detail: s.holiday_name ?? "No absences on non-working days", icon: <CalendarOff aria-hidden />, tone: "warning" as const },
        s.late_tracking
          ? { label: "Late arrivals", value: s.late !== null ? `${s.late}` : "—", detail: s.late !== null ? "After start time plus grace" : "Not a working day", icon: <TriangleAlert aria-hidden />, tone: "warning" as const }
          : { label: "Incomplete", value: `${s.incomplete}`, detail: "Set work hours in Settings to track lateness", icon: <TriangleAlert aria-hidden />, tone: "warning" as const },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title={isToday ? "Today" : formatDay(date)}
        description={
          s
            ? s.day_state === "holiday"
              ? `Holiday: ${s.holiday_name}.`
              : s.day_state === "non_working"
                ? "Not a working day under the current attendance policy."
                : s.day_state === "in_progress"
                  ? "Day in progress. Absences are counted once the working day ends."
                  : "Final figures for this day."
            : "Attendance overview"
        }
        actions={
          <>
            <label className="sr-only" htmlFor="dashboard-date">
              Date
            </label>
            <Input
              id="dashboard-date"
              type="date"
              value={date}
              max={today}
              onChange={(e) => setParams(e.target.value && e.target.value !== today ? { date: e.target.value } : {})}
              className="w-auto min-w-0 flex-1 xs:w-[170px] xs:flex-none"
            />
            {!isToday && (
              <Button onClick={() => setParams({})}>Today</Button>
            )}
            <Button
              onClick={() => void summary.refetch()}
              loading={summary.isFetching && !summary.isPending}
              icon={<RefreshCw aria-hidden />}
              aria-label="Refresh"
              size="icon"
            />
          </>
        }
      />

      {summary.isError && !s ? (
        <Panel>
          <ErrorState message={summary.error.message} onRetry={() => void summary.refetch()} />
        </Panel>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 xs:grid-cols-2 xl:grid-cols-4">
            {s
              ? stats.map((stat) => <Stat key={stat.label} {...stat} />)
              : Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[126px] rounded-panel" />)}
          </div>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Panel>
              <PanelHeader title="Attendance, last 7 days" description={s ? `Up to ${formatDay(s.date)}. Bars show present against expected employees.` : undefined} />
              {s ? <TrendChart trend={s.trend} /> : <Skeleton className="m-5 h-[220px]" />}
            </Panel>
            <Panel>
              <PanelHeader title="Recent activity" description="Latest punches across all employees" />
              {s ? <ActivityFeed items={s.recent_activity} /> : <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>}
            </Panel>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Panel>
              <PanelHeader title="Quick actions" />
              <QuickActions />
            </Panel>
            <Panel>
              <PanelHeader title="Workforce" description="Employee records right now" />
              {s ? <Coverage s={s} /> : <Skeleton className="m-5 h-24" />}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
