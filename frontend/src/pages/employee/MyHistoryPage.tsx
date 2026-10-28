import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarSearch, FilterX } from "lucide-react";
import { apiGet } from "../../lib/api";
import { formatDay, formatDuration, formatTime, formatWeekday } from "../../lib/format";
import type { Attendance, Paged } from "../../lib/types";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input, Select } from "../../components/ui/input";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";
import { MobileList, Pagination, Table, Td, Th, Tr } from "../../components/ui/table";
import { LateBadge, SessionStatusBadge } from "../../components/attendance";

const PAGE_SIZE = 15;

export function MyHistoryPage() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [from, to, status]);

  const invalidRange = !!from && !!to && from > to;
  const query = useQuery({
    queryKey: ["me", "history", { from, to, status, page }],
    queryFn: () => apiGet<Paged<Attendance>>("/me/attendance", { from, to, status, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    enabled: !invalidRange,
  });
  const filtered = !!(from || to || status);
  const rows = query.data?.items ?? [];

  return (
    <div>
      <PageHeader title="My attendance history" description="Every day you punched in, with times and hours worked." />
      <Panel>
        <div className="grid grid-cols-1 gap-3 p-4 xs:grid-cols-2 lg:grid-cols-[180px_180px_200px_auto] lg:items-end">
          <Field label="From">{(id) => <Input id={id} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="To" error={invalidRange ? "Must be on or after the 'from' date." : undefined}>
            {(id, d, invalid) => <Input id={id} type="date" value={to} min={from || undefined} aria-describedby={d} invalid={invalid} onChange={(e) => setTo(e.target.value)} />}
          </Field>
          <Field label="Status">
            {(id) => (
              <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="completed">Completed</option>
                <option value="open">On shift</option>
                <option value="incomplete">Incomplete</option>
              </Select>
            )}
          </Field>
          {filtered && (
            <Button
              variant="ghost"
              icon={<FilterX aria-hidden />}
              onClick={() => {
                setFrom("");
                setTo("");
                setStatus("");
              }}
              className="justify-self-start"
            >
              Clear filters
            </Button>
          )}
        </div>

        <div className="border-t border-white/10">
          {query.isPending && !invalidRange ? (
            <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
          ) : query.isError ? (
            <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<CalendarSearch aria-hidden />}
              title={filtered ? "No records match these filters" : "No attendance recorded yet"}
              description={filtered ? "Try a wider date range or a different status." : "Your punches will appear here after your first punch-in."}
            />
          ) : (
            <>
              <Table label="My attendance" className="hidden md:block">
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
                  {rows.map((row) => (
                    <Tr key={row.id}>
                      <Td>
                        <span className="font-medium">{formatDay(row.punch_date)}</span>{" "}
                        <span className="text-xs text-subtle">{formatWeekday(row.punch_date)}</span>
                      </Td>
                      <Td>
                        {formatTime(row.punch_in_at)} <LateBadge minutes={row.late_minutes} />
                      </Td>
                      <Td>{formatTime(row.punch_out_at)}</Td>
                      <Td>{formatDuration(row.duration_minutes)}</Td>
                      <Td>
                        <SessionStatusBadge session={row} />
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <MobileList label="My attendance">
                {rows.map((row) => (
                  <li key={row.id} className="flex items-start gap-3 px-4 py-3.5">
                    <div className="w-11 shrink-0 text-center">
                      <p className="text-2xs font-semibold text-subtle">{formatWeekday(row.punch_date)}</p>
                      <p className="text-lg font-semibold leading-tight">{row.punch_date.slice(8)}</p>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13.5px] font-medium">
                        {formatTime(row.punch_in_at)} – {row.punch_out_at ? formatTime(row.punch_out_at) : "…"}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {formatDay(row.punch_date)}, {formatDuration(row.duration_minutes)} <LateBadge minutes={row.late_minutes} />
                      </p>
                    </div>
                    <SessionStatusBadge session={row} />
                  </li>
                ))}
              </MobileList>
            </>
          )}
        </div>
        {query.data && query.data.total > 0 && (
          <Pagination page={page} pageSize={PAGE_SIZE} total={query.data.total} onPage={setPage} />
        )}
      </Panel>
    </div>
  );
}
