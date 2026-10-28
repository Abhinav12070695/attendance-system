import { useEffect, useState } from "react";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, History, Save, ScrollText, Settings2, Trash2 } from "lucide-react";
import { ApiError, apiGet, apiSend } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import type { AttendancePolicy, AuditEntry, Paged } from "../../lib/types";
import { cn } from "../../lib/utils";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field, FormError } from "../../components/ui/field";
import { Input, Select } from "../../components/ui/input";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { Pagination } from "../../components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { useToast } from "../../components/Toast";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const schema = z
  .object({
    work_start: z.string(),
    work_end: z.string(),
    grace_minutes: z.coerce.number().int("Whole minutes only.").min(0, "0 or more.").max(180, "At most 180."),
    working_days: z.array(z.number()).min(1, "Choose at least one working day."),
    max_session_hours: z.coerce.number().int().min(4, "At least 4 hours.").max(24, "At most 24 hours."),
    holidays: z.array(z.object({ date: z.string().min(1, "Choose a date."), name: z.string().trim().min(1, "Name the holiday.").max(80) })),
  })
  .refine((v) => !(v.work_start && v.work_end && v.work_end <= v.work_start), { message: "Work end must be later than work start.", path: ["work_end"] })
  .refine((v) => new Set(v.holidays.map((h) => h.date)).size === v.holidays.length, { message: "Each holiday date can be listed once.", path: ["holidays"] });
type Values = z.input<typeof schema>;
type Output = z.output<typeof schema>;

function PolicyForm({ policy }: { policy: AttendancePolicy }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const toValues = (p: AttendancePolicy): Values => ({
    work_start: p.work_start ?? "",
    work_end: p.work_end ?? "",
    grace_minutes: p.grace_minutes,
    working_days: p.working_days,
    max_session_hours: p.max_session_hours,
    holidays: p.holidays,
  });
  const form = useForm<Values, unknown, Output>({ resolver: zodResolver(schema), defaultValues: toValues(policy) });
  const holidays = useFieldArray({ control: form.control, name: "holidays" });
  const { errors, isSubmitting, isDirty } = form.formState;
  const days = form.watch("working_days");
  const start = form.watch("work_start");

  useEffect(() => form.reset(toValues(policy)), [policy, form]);

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const saved = await apiSend<AttendancePolicy>("PUT", "/settings/attendance-policy", {
        ...values,
        work_start: values.work_start || null,
        work_end: values.work_end || null,
        holidays: [...values.holidays].sort((a, b) => a.date.localeCompare(b.date)),
      });
      queryClient.setQueryData(["settings", "policy"], saved);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["reports"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      toast.success("Attendance policy saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The policy could not be saved.");
    }
  });

  return (
    <form onSubmit={submit} noValidate className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-4">
        <Panel>
          <PanelHeader title="Working days" description="Days on which employees are expected. Absences are only counted on working days." />
          <div className="p-5 pt-4">
            <div className="grid grid-cols-4 gap-2 xs:grid-cols-7" role="group" aria-label="Working days">
              {DAYS.map((label, index) => {
                const on = days.includes(index);
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      form.setValue("working_days", on ? days.filter((d) => d !== index) : [...days, index].sort(), { shouldDirty: true, shouldValidate: true })
                    }
                    className={cn(
                      "h-11 rounded-control text-[13px] font-semibold ring-1 ring-inset transition-colors",
                      on ? "bg-gradient-to-b from-accent/30 to-accent-violet/20 text-ink ring-accent/40" : "bg-white/[0.04] text-subtle ring-white/10 hover:text-ink",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {errors.working_days && (
              <p role="alert" className="mt-2 text-[13px] text-danger">
                {errors.working_days.message}
              </p>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Working hours" description="Optional. With a start time, late arrivals are tracked; with an end time, today's absences are counted after it." />
          <div className="grid gap-4 p-5 pt-4 sm:grid-cols-3">
            <Field label="Work starts" optional error={errors.work_start?.message}>
              {(id, d, invalid) => <Input id={id} type="time" aria-describedby={d} invalid={invalid} {...form.register("work_start")} />}
            </Field>
            <Field label="Work ends" optional error={errors.work_end?.message}>
              {(id, d, invalid) => <Input id={id} type="time" aria-describedby={d} invalid={invalid} {...form.register("work_end")} />}
            </Field>
            <Field label="Grace period (minutes)" error={errors.grace_minutes?.message} hint={start ? "Punches within this time count as on time." : "Used once a start time is set."}>
              {(id, d, invalid) => <Input id={id} type="number" min={0} max={180} inputMode="numeric" aria-describedby={d} invalid={invalid} {...form.register("grace_minutes")} />}
            </Field>
          </div>
        </Panel>

        <Panel>
          <PanelHeader
            title="Holidays"
            description="No absences are counted on these dates."
            actions={
              <Button size="sm" onClick={() => holidays.append({ date: "", name: "" })} icon={<CalendarPlus aria-hidden />}>
                Add holiday
              </Button>
            }
          />
          <div className="p-5 pt-4">
            {holidays.fields.length === 0 ? (
              <p className="text-[13px] text-subtle">No holidays listed.</p>
            ) : (
              <ul className="space-y-2.5">
                {holidays.fields.map((field, index) => (
                  <li key={field.id} className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[180px_1fr_auto] sm:items-start">
                    <div className="col-span-2 sm:col-span-1">
                      <label className="sr-only" htmlFor={`holiday-date-${index}`}>
                        Holiday date
                      </label>
                      <Input id={`holiday-date-${index}`} type="date" invalid={!!errors.holidays?.[index]?.date} {...form.register(`holidays.${index}.date`)} />
                      {errors.holidays?.[index]?.date && <p className="mt-1 text-xs text-danger">{errors.holidays[index]?.date?.message}</p>}
                    </div>
                    <div>
                      <label className="sr-only" htmlFor={`holiday-name-${index}`}>
                        Holiday name
                      </label>
                      <Input id={`holiday-name-${index}`} placeholder="For example Diwali" invalid={!!errors.holidays?.[index]?.name} {...form.register(`holidays.${index}.name`)} />
                      {errors.holidays?.[index]?.name && <p className="mt-1 text-xs text-danger">{errors.holidays[index]?.name?.message}</p>}
                    </div>
                    <Button variant="ghost" size="icon" onClick={() => holidays.remove(index)} aria-label={`Remove holiday ${index + 1}`}>
                      <Trash2 aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {errors.holidays?.root?.message || (errors.holidays as { message?: string } | undefined)?.message ? (
              <p role="alert" className="mt-2 text-[13px] text-danger">
                {errors.holidays?.root?.message ?? (errors.holidays as { message?: string }).message}
              </p>
            ) : null}
          </div>
        </Panel>
      </div>

      <div className="space-y-4">
        <Panel>
          <PanelHeader title="Missing punch-outs" />
          <div className="p-5 pt-4">
            <Field label="Close as incomplete after" error={errors.max_session_hours?.message} hint="A session still open after this many hours is closed without a duration. Overnight shifts can be punched out within this time.">
              {(id, d) => (
                <Select id={id} aria-describedby={d} {...form.register("max_session_hours")}>
                  {[8, 10, 12, 14, 16, 18, 20, 24].map((h) => (
                    <option key={h} value={h}>
                      {h} hours
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </Panel>
        <Panel className="p-5">
          <p className="text-[13px] font-semibold text-ink">How days are counted</p>
          <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-muted">
            <li>Present: punched in that day, whatever the status.</li>
            <li>Absent: a working day that has ended with no punch. Today counts only after the end time.</li>
            <li>Late: punched in after start time plus grace, on a working day.</li>
            <li>One session per employee per day. Administrators can correct missing punch-outs.</li>
          </ul>
          {policy.updated_at && <p className="mt-3 text-xs text-subtle">Last saved {formatDateTime(policy.updated_at)}.</p>}
        </Panel>
        <FormError message={error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={isSubmitting} disabled={!isDirty} icon={<Save aria-hidden />} className="flex-1">
            Save policy
          </Button>
          <Button onClick={() => form.reset(toValues(policy))} disabled={!isDirty || isSubmitting}>
            Discard
          </Button>
        </div>
      </div>
    </form>
  );
}

const ACTION_LABELS: Record<string, { label: string; tone: "accent" | "success" | "warning" | "danger" | "violet" | "neutral" }> = {
  "auth.setup": { label: "Setup", tone: "violet" },
  "auth.password_change": { label: "Password", tone: "neutral" },
  "user.create": { label: "Account created", tone: "accent" },
  "user.update": { label: "Account changed", tone: "accent" },
  "employee.create": { label: "Employee added", tone: "success" },
  "employee.update": { label: "Employee edited", tone: "neutral" },
  "employee.deactivate": { label: "Deactivated", tone: "danger" },
  "face.enroll": { label: "Face enrolled", tone: "success" },
  "face.erase": { label: "Face removed", tone: "danger" },
  "attendance.correct": { label: "Correction", tone: "warning" },
  "attendance.capture": { label: "Camera punch", tone: "accent" },
  "settings.update": { label: "Policy", tone: "violet" },
};

function AuditLog() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  useEffect(() => setPage(1), [action]);
  const logs = useQuery({
    queryKey: ["audit", { page, action }],
    queryFn: () => apiGet<Paged<AuditEntry>>("/audit-logs", { page, action, page_size: 25 }),
    placeholderData: keepPreviousData,
  });
  return (
    <Panel>
      <PanelHeader
        title="Audit log"
        description="Administrative changes, newest first. Entries never contain passwords, Aadhaar numbers or face data."
        actions={
          <Select aria-label="Filter by type" value={action} onChange={(e) => setAction(e.target.value)} className="w-44">
            <option value="">All changes</option>
            <option value="employee">Employees</option>
            <option value="face">Face data</option>
            <option value="user">Accounts</option>
            <option value="attendance">Corrections</option>
            <option value="settings">Policy</option>
            <option value="auth">Sign-in</option>
          </Select>
        }
      />
      <div className="mt-3 border-t border-white/10">
        {logs.isPending ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : logs.isError ? (
          <ErrorState message={logs.error.message} onRetry={() => void logs.refetch()} />
        ) : logs.data.items.length === 0 ? (
          <EmptyState icon={<ScrollText aria-hidden />} title="No entries" />
        ) : (
          <ol className="divide-y divide-white/[0.07]">
            {logs.data.items.map((entry) => {
              const meta = ACTION_LABELS[entry.action] ?? { label: entry.action, tone: "neutral" as const };
              return (
                <li key={entry.id} className="grid gap-1 px-5 py-3 sm:grid-cols-[150px_140px_1fr] sm:items-baseline sm:gap-4">
                  <time className="text-xs text-subtle" dateTime={entry.at}>
                    {formatDateTime(entry.at)}
                  </time>
                  <span>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                  </span>
                  <p className="text-[13.5px] text-ink">
                    {entry.summary} <span className="text-muted">by {entry.actor_name}</span>
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {logs.data && logs.data.total > 0 && <Pagination page={page} pageSize={25} total={logs.data.total} onPage={setPage} noun="entries" />}
    </Panel>
  );
}

export function SettingsPage() {
  const policy = useQuery({ queryKey: ["settings", "policy"], queryFn: () => apiGet<AttendancePolicy>("/settings/attendance-policy") });
  return (
    <div>
      <PageHeader title="Settings" description="The attendance policy used by the dashboard, reports and employee summaries, and the record of administrative changes." />
      <Tabs defaultValue="policy">
        <TabsList label="Settings sections" className="mb-4">
          <TabsTrigger value="policy">
            <Settings2 aria-hidden />
            Attendance policy
          </TabsTrigger>
          <TabsTrigger value="audit">
            <History aria-hidden />
            Audit log
          </TabsTrigger>
        </TabsList>
        <TabsContent value="policy">
          {policy.isPending ? (
            <Skeleton className="h-96 rounded-panel" />
          ) : policy.isError ? (
            <Panel>
              <ErrorState message={policy.error.message} onRetry={() => void policy.refetch()} />
            </Panel>
          ) : (
            <PolicyForm policy={policy.data} />
          )}
        </TabsContent>
        <TabsContent value="audit">
          <AuditLog />
        </TabsContent>
      </Tabs>
    </div>
  );
}
