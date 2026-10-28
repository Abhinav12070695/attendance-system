import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Download, FilterX, Info, PencilLine } from "lucide-react";
import { ApiError, apiDownload, apiGet, apiSend } from "../../lib/api";
import {
  formatDateTime,
  formatDay,
  formatDuration,
  formatTime,
  getAppTimezone,
  toZonedInputValue,
  todayInAppZone,
  zonedInputToIso,
} from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { Attendance, Paged, Verification } from "../../lib/types";
import { downloadBlob } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Dialog } from "../../components/ui/dialog";
import { Field, FormError } from "../../components/ui/field";
import { Input, SearchInput, Select, Textarea } from "../../components/ui/input";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";
import { MobileList, Pagination, SortTh, Table, Td, Th, Tr } from "../../components/ui/table";
import { LateBadge, SessionStatusBadge } from "../../components/attendance";
import { useToast } from "../../components/Toast";

type Sort = "punch_in_at" | "punch_date" | "emp_code" | "employee_name";
const PAGE_SIZE = 20;

function VerificationLine({ label, v }: { label: string; v: Verification | null }) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5 xs:flex-row xs:justify-between xs:gap-4">
      <dt className="text-[13px] text-subtle">{label}</dt>
      <dd className="text-[13px] text-ink xs:text-right">
        {v ? (
          <>
            {v.verified ? "Verified" : "Not verified"}, distance {v.distance.toFixed(3)} (limit {v.threshold.toFixed(2)}), {v.model} / {v.metric}
            {v.liveness_checked ? ", liveness checked" : ""}
          </>
        ) : (
          "—"
        )}
      </dd>
    </div>
  );
}

function DetailsDialog({ record, onClose }: { record: Attendance; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${record.employee_name}, ${formatDay(record.punch_date)}`} description={record.emp_code}>
      <dl className="divide-y divide-white/[0.07]">
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-[13px] text-subtle">Status</dt>
          <dd>
            <SessionStatusBadge session={record} />
          </dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-[13px] text-subtle">Punch in</dt>
          <dd className="text-[13px]">
            {formatDateTime(record.punch_in_at)} <LateBadge minutes={record.late_minutes} />
          </dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-[13px] text-subtle">Punch out</dt>
          <dd className="text-[13px]">{formatDateTime(record.punch_out_at)}</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-[13px] text-subtle">Duration</dt>
          <dd className="text-[13px]">{formatDuration(record.duration_minutes)}</dd>
        </div>
        <VerificationLine label="Punch-in check" v={record.punch_in_verification} />
        <VerificationLine label="Punch-out check" v={record.punch_out_verification} />
        {record.correction && (
          <div className="py-2.5">
            <dt className="text-[13px] text-subtle">Correction</dt>
            <dd className="mt-1 text-[13px] text-ink">
              Punch-out set by {record.correction.by_name} on {formatDateTime(record.correction.at)} (was {record.correction.previous_status}): “{record.correction.note}”
            </dd>
          </div>
        )}
      </dl>
    </Dialog>
  );
}

const correctionSchema = z.object({
  punch_out: z.string().min(1, "Choose the punch-out date and time."),
  note: z.string().transform((v) => v.replace(/\s+/g, " ").trim()).pipe(z.string().min(3, "Explain the correction in a few words.").max(300)),
});
type CorrectionIn = z.input<typeof correctionSchema>;
type CorrectionOut = z.output<typeof correctionSchema>;

function CorrectionDialog({ record, onClose }: { record: Attendance; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<CorrectionIn, unknown, CorrectionOut>({
    resolver: zodResolver(correctionSchema),
    defaultValues: { punch_out: toZonedInputValue(new Date(new Date(record.punch_in_at).getTime() + 8 * 3600_000 > Date.now() ? Date.now() : new Date(record.punch_in_at).getTime() + 8 * 3600_000).toISOString()), note: "" },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await apiSend<Attendance>("POST", `/attendance/${record.id}/correct`, { punch_out_at: zonedInputToIso(values.punch_out), note: values.note });
      void queryClient.invalidateQueries({ queryKey: ["attendance"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Punch-out recorded as a correction.");
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The correction could not be saved.");
    }
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Record missing punch-out"
      description={`${record.employee_name} (${record.emp_code}) punched in at ${formatDateTime(record.punch_in_at)}. The correction and your note are kept with the record and in the audit log.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={isSubmitting} onClick={() => void submit()} icon={<PencilLine aria-hidden />}>
            Save correction
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label={`Punch-out time (${getAppTimezone()})`} error={errors.punch_out?.message} hint="Must be after punch-in, not in the future, within 24 hours.">
          {(id, d, invalid) => <Input id={id} type="datetime-local" aria-describedby={d} invalid={invalid} {...form.register("punch_out")} />}
        </Field>
        <Field label="Note" error={errors.note?.message}>
          {(id, d, invalid) => <Textarea id={id} aria-describedby={d} invalid={invalid} placeholder="For example: forgot to punch out; supervisor confirmed 6:00 PM" {...form.register("note")} />}
        </Field>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

export function AttendanceRecordsPage() {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState<Sort>("punch_in_at");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [details, setDetails] = useState<Attendance | null>(null);
  const [correcting, setCorrecting] = useState<Attendance | null>(null);
  const debounced = useDebounced(search);
  useEffect(() => setPage(1), [debounced, from, to, status, sort, order]);

  const invalidRange = !!from && !!to && from > to;
  const filters = { search: debounced, from, to, status };
  const query = useQuery({
    queryKey: ["attendance", { ...filters, sort, order, page }],
    queryFn: () => apiGet<Paged<Attendance>>("/attendance", { ...filters, sort, order, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: !invalidRange,
  });
  const rows = query.data?.items ?? [];
  const filtered = !!(debounced || from || to || status);

  const onSort = (field: Sort) => {
    if (field === sort) setOrder(order === "asc" ? "desc" : "asc");
    else {
      setSort(field);
      setOrder(field === "punch_in_at" || field === "punch_date" ? "desc" : "asc");
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await apiDownload("/attendance/export.csv", filters);
      downloadBlob(blob, filename ?? `attendance-${todayInAppZone()}.csv`);
      toast.success("CSV downloaded.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  };

  const canCorrect = (r: Attendance) => r.status === "incomplete" || (r.status === "open" && r.punch_date !== todayInAppZone());

  return (
    <div>
      <PageHeader
        title="Attendance records"
        description={`All sessions, newest first. Times are in ${getAppTimezone()}.`}
        actions={
          <Button onClick={() => void exportCsv()} loading={exporting} icon={<Download aria-hidden />} disabled={invalidRange || (query.data?.total ?? 0) === 0} className="w-full xs:w-auto">
            Export CSV
          </Button>
        }
      />
      <Panel>
        <div className="grid grid-cols-1 gap-3 p-4 xs:grid-cols-2 lg:grid-cols-[1fr_160px_160px_190px_auto] lg:items-end">
          <Field label="Employee" className="xs:col-span-2 lg:col-span-1">
            {(id) => <SearchInput id={id} value={search} onChange={setSearch} label="Search by employee ID or name" placeholder="Employee ID or name" />}
          </Field>
          <Field label="From">{(id) => <Input id={id} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="To" error={invalidRange ? "On or after 'from'." : undefined}>
            {(id, d, invalid) => <Input id={id} type="date" value={to} min={from || undefined} aria-describedby={d} invalid={invalid} onChange={(e) => setTo(e.target.value)} />}
          </Field>
          <Field label="Status">
            {(id) => (
              <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All statuses</option>
                <option value="open">On shift</option>
                <option value="completed">Completed</option>
                <option value="incomplete">Incomplete (no punch-out)</option>
                <option value="corrected">Corrected by an administrator</option>
              </Select>
            )}
          </Field>
          {filtered ? (
            <Button
              variant="ghost"
              icon={<FilterX aria-hidden />}
              onClick={() => {
                setSearch("");
                setFrom("");
                setTo("");
                setStatus("");
              }}
            >
              Clear
            </Button>
          ) : (
            <span className="hidden lg:block" />
          )}
        </div>

        <div className="border-t border-white/10">
          {query.isPending && !invalidRange ? (
            <div className="space-y-2 p-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
          ) : query.isError ? (
            <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<ClipboardList aria-hidden />}
              title={filtered ? "No records match these filters" : "No attendance recorded yet"}
              description={filtered ? "Widen the date range or clear the filters." : "Records appear after the first punch-in."}
              action={
                !filtered && (
                  <Button asChild variant="primary">
                    <Link to="/attendance/station">Open punch station</Link>
                  </Button>
                )
              }
            />
          ) : (
            <>
              <Table label="Attendance records" className="hidden md:block">
                <thead>
                  <tr>
                    <SortTh label="Employee" field="employee_name" sort={sort} order={order} onSort={onSort} />
                    <SortTh label="Date" field="punch_date" sort={sort} order={order} onSort={onSort} />
                    <SortTh label="Punch in" field="punch_in_at" sort={sort} order={order} onSort={onSort} />
                    <Th>Punch out</Th>
                    <Th>Duration</Th>
                    <Th>Status</Th>
                    <Th className="w-[1%]">
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Tr key={r.id}>
                      <Td>
                        <Link to={`/employees/${r.employee_id}`} className="font-semibold text-ink hover:underline">
                          {r.employee_name}
                        </Link>
                        <span className="block text-xs text-muted">{r.emp_code}</span>
                      </Td>
                      <Td className="whitespace-nowrap">{formatDay(r.punch_date)}</Td>
                      <Td className="whitespace-nowrap">
                        {formatTime(r.punch_in_at)}
                        <span className="block">
                          <LateBadge minutes={r.late_minutes} />
                        </span>
                      </Td>
                      <Td className="whitespace-nowrap">{r.punch_out_at ? formatTime(r.punch_out_at) : "—"}</Td>
                      <Td className="whitespace-nowrap">{formatDuration(r.duration_minutes)}</Td>
                      <Td>
                        <SessionStatusBadge session={r} />
                      </Td>
                      <Td>
                        <div className="flex justify-end gap-1">
                          {canCorrect(r) && (
                            <Button size="sm" variant="ghost" onClick={() => setCorrecting(r)} icon={<PencilLine aria-hidden />}>
                              Correct
                            </Button>
                          )}
                          <Button size="icon-sm" variant="ghost" onClick={() => setDetails(r)} aria-label={`Details for ${r.employee_name} on ${formatDay(r.punch_date)}`}>
                            <Info aria-hidden />
                          </Button>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <MobileList label="Attendance records">
                {rows.map((r) => (
                  <li key={r.id} className="px-4 py-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <button type="button" onClick={() => setDetails(r)} className="min-w-0 text-left">
                        <span className="block truncate text-sm font-semibold text-ink">{r.employee_name}</span>
                        <span className="block text-xs text-muted">
                          {r.emp_code}, {formatDay(r.punch_date)}
                        </span>
                      </button>
                      <SessionStatusBadge session={r} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <span>
                        {formatTime(r.punch_in_at)} – {r.punch_out_at ? formatTime(r.punch_out_at) : "…"}{" "}
                        <span className="text-muted">({formatDuration(r.duration_minutes)})</span> <LateBadge minutes={r.late_minutes} />
                      </span>
                      {canCorrect(r) && (
                        <Button size="sm" variant="ghost" onClick={() => setCorrecting(r)} icon={<PencilLine aria-hidden />}>
                          Correct
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </MobileList>
            </>
          )}
        </div>
        {query.data && query.data.total > 0 && <Pagination page={page} pageSize={PAGE_SIZE} total={query.data.total} onPage={setPage} />}
      </Panel>
      {details && <DetailsDialog record={details} onClose={() => setDetails(null)} />}
      {correcting && <CorrectionDialog record={correcting} onClose={() => setCorrecting(null)} />}
    </div>
  );
}
