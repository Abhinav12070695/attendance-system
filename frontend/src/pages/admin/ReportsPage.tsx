import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BarChart3, Download } from "lucide-react";
import { ApiError, apiDownload, apiGet } from "../../lib/api";
import { currentMonthInAppZone, formatDay, formatDuration, formatHours, formatMonth } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { MonthlyReport, MonthlyReportRow } from "../../lib/types";
import { cn, downloadBlob } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input, SearchInput } from "../../components/ui/input";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { MobileList, Pagination, Table, Td, Th, Tr } from "../../components/ui/table";
import { useToast } from "../../components/Toast";
import { StatusBadge } from "./EmployeesPage";

const PAGE_SIZE = 25;

function Rate({ value }: { value: number | null }) {
  if (value === null) return <span className="text-subtle">—</span>;
  const tone = value >= 90 ? "bg-success" : value >= 75 ? "bg-warning" : "bg-danger";
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-white/10" aria-hidden>
        <span className={cn("block h-full rounded-full", tone)} style={{ width: `${Math.min(value, 100)}%` }} />
      </span>
      <span className="tabular-nums">{value}%</span>
    </span>
  );
}

function Totals({ t, lateTracking }: { t: MonthlyReportRow; lateTracking: boolean }) {
  const items = [
    { label: "Present days", value: `${t.present_days}`, sub: `of ${t.working_days} expected` },
    { label: "Absent days", value: `${t.absent_days}`, sub: "working days that ended without a punch" },
    { label: "Hours worked", value: formatHours(t.total_minutes), sub: "completed sessions" },
    lateTracking
      ? { label: "Late arrivals", value: `${t.late_days ?? 0}`, sub: `${t.incomplete_days} incomplete days` }
      : { label: "Incomplete days", value: `${t.incomplete_days}`, sub: "no punch-out recorded" },
  ];
  return (
    <div className="grid grid-cols-1 gap-2.5 p-4 pt-3 xs:grid-cols-2 lg:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="rounded-tile bg-white/[0.045] px-4 py-3 ring-1 ring-inset ring-white/[0.08]">
          <p className="text-xs font-semibold text-subtle">{i.label}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight">{i.value}</p>
          <p className="mt-0.5 text-xs text-muted">{i.sub}</p>
        </div>
      ))}
    </div>
  );
}

export function ReportsPage() {
  const toast = useToast();
  const thisMonth = currentMonthInAppZone();
  const [month, setMonth] = useState(thisMonth);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const debounced = useDebounced(search);
  useEffect(() => setPage(1), [month, debounced]);

  const report = useQuery({
    queryKey: ["reports", "monthly", { month, search: debounced, page }],
    queryFn: () => apiGet<MonthlyReport>("/reports/monthly", { month, search: debounced, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: /^\d{4}-\d{2}$/.test(month),
  });
  const r = report.data;

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await apiDownload("/reports/monthly.csv", { month, search: debounced });
      downloadBlob(blob, filename ?? `attendance-report-${month}.csv`);
      toast.success("Report downloaded.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Monthly report"
        description="Per-employee attendance for a month, using the working days, hours and holidays set in Settings."
        actions={
          <Button onClick={() => void exportCsv()} loading={exporting} disabled={!r || r.total === 0} icon={<Download aria-hidden />} className="w-full xs:w-auto">
            Export CSV
          </Button>
        }
      />

      <Panel>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[200px_1fr] sm:items-end">
          <Field label="Month">{(id) => <Input id={id} type="month" value={month} max={thisMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field>
          <Field label="Employee">{(id) => <SearchInput id={id} value={search} onChange={setSearch} label="Filter employees" placeholder="Employee ID or name" />}</Field>
        </div>
        {r && (
          <>
            <PanelHeader
              className="border-t border-white/10 pt-4"
              title={formatMonth(r.month)}
              description={`Through ${formatDay(r.through)}${r.month === thisMonth ? ", today is in progress" : ""}. Overall attendance rate: ${r.totals.attendance_rate ?? "—"}${r.totals.attendance_rate !== null ? "%" : ""}.`}
            />
            <Totals t={r.totals} lateTracking={r.late_tracking} />
          </>
        )}
      </Panel>

      <Panel className="mt-4">
        {report.isPending ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
        ) : report.isError ? (
          <ErrorState message={report.error.message} onRetry={() => void report.refetch()} />
        ) : !r || r.items.length === 0 ? (
          <EmptyState
            icon={<BarChart3 aria-hidden />}
            title="Nothing to report for this month"
            description={debounced ? "No employees match the filter." : "No employees were on the books, or no attendance was recorded."}
            action={
              !debounced && (
                <Button asChild>
                  <Link to="/employees">Go to employees</Link>
                </Button>
              )
            }
          />
        ) : (
          <>
            <Table label={`Monthly report for ${formatMonth(r.month)}`} className="hidden md:block">
              <thead>
                <tr>
                  <Th>Employee</Th>
                  <Th className="text-right">Working days</Th>
                  <Th className="text-right">Present</Th>
                  <Th className="text-right">Absent</Th>
                  <Th className="text-right">Incomplete</Th>
                  {r.late_tracking && <Th className="text-right">Late</Th>}
                  <Th className="text-right">Hours</Th>
                  <Th className="text-right">Avg / day</Th>
                  <Th>Rate</Th>
                </tr>
              </thead>
              <tbody>
                {r.items.map((row) => (
                  <Tr key={row.employee_id}>
                    <Td>
                      <Link to={`/employees/${row.employee_id}`} className="font-semibold text-ink hover:underline">
                        {row.name}
                      </Link>
                      <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        {row.emp_code} {row.status === "inactive" && <StatusBadge status="inactive" />}
                      </span>
                    </Td>
                    <Td className="text-right tabular-nums">{row.working_days}</Td>
                    <Td className="text-right tabular-nums">{row.present_days}</Td>
                    <Td className={cn("text-right tabular-nums", row.absent_days > 0 && "text-danger")}>{row.absent_days}</Td>
                    <Td className={cn("text-right tabular-nums", row.incomplete_days > 0 && "text-warning")}>{row.incomplete_days}</Td>
                    {r.late_tracking && <Td className={cn("text-right tabular-nums", (row.late_days ?? 0) > 0 && "text-warning")}>{row.late_days ?? 0}</Td>}
                    <Td className="text-right tabular-nums">{formatHours(row.total_minutes)}</Td>
                    <Td className="text-right tabular-nums">{formatDuration(row.average_minutes)}</Td>
                    <Td>
                      <Rate value={row.attendance_rate} />
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <MobileList label={`Monthly report for ${formatMonth(r.month)}`}>
              {r.items.map((row) => (
                <li key={row.employee_id} className="px-4 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <Link to={`/employees/${row.employee_id}`} className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{row.name}</span>
                      <span className="text-xs text-muted">{row.emp_code}</span>
                    </Link>
                    <Rate value={row.attendance_rate} />
                  </div>
                  <dl className="mt-2.5 grid grid-cols-4 gap-2 text-center">
                    {[
                      ["Present", row.present_days],
                      ["Absent", row.absent_days],
                      ["Late", r.late_tracking ? (row.late_days ?? 0) : "—"],
                      ["Hours", (row.total_minutes / 60).toFixed(1)],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-white/[0.045] py-1.5">
                        <dt className="text-2xs text-subtle">{label}</dt>
                        <dd className="text-sm font-semibold tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </MobileList>
            <Pagination page={page} pageSize={PAGE_SIZE} total={r.total} onPage={setPage} noun="employees" />
          </>
        )}
      </Panel>
    </div>
  );
}
