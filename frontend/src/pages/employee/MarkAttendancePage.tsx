import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck2, History, Home } from "lucide-react";
import { apiUpload, idempotencyHeader } from "../../lib/api";
import { formatDuration, formatTime } from "../../lib/format";
import type { PunchResult } from "../../lib/types";
import { Button } from "../../components/ui/button";
import { EmptyState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel, PanelHeader } from "../../components/ui/panel";
import { PunchFlow, PunchSuccess, SessionStatusBadge } from "../../components/attendance";
import { useToast } from "../../components/Toast";
import { StatusProblem, useMyStatus } from "./shared";

export function MarkAttendancePage() {
  const status = useMyStatus();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [done, setDone] = useState<PunchResult | null>(null);

  if (status.isError) return <StatusProblem error={status.error} onRetry={() => void status.refetch()} />;
  const s = status.data;

  const onDone = (result: PunchResult) => {
    setDone(result);
    toast.success(result.action === "punch_in" ? "Punch-in recorded." : "Punch-out recorded.");
    // Everything that shows attendance reloads from the server.
    void queryClient.invalidateQueries({ queryKey: ["me"] });
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Mark attendance" description="Take a photo of your face. The server checks it against your registered photo before recording the time." />
      {done ? (
        <Panel className="p-5">
          <PunchSuccess result={done}>
            <Button asChild variant="primary">
              <Link to="/">
                <Home aria-hidden />
                Back to my dashboard
              </Link>
            </Button>
            <Button asChild>
              <Link to="/attendance/history">
                <History aria-hidden />
                View my history
              </Link>
            </Button>
          </PunchSuccess>
        </Panel>
      ) : !s ? (
        <Panel className="p-5">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="mt-4 aspect-[4/3] w-full rounded-tile" />
        </Panel>
      ) : s.next_action ? (
        <Panel>
          <PanelHeader
            title={s.next_action === "punch_in" ? "Punch in" : "Punch out"}
            description={
              s.next_action === "punch_out" && s.open_session
                ? `Punched in at ${formatTime(s.open_session.punch_in_at)}`
                : s.work_start
                  ? `Work starts at ${s.work_start}`
                  : "Look straight at the camera in good light."
            }
            actions={s.open_session ? <SessionStatusBadge session={s.open_session} /> : null}
          />
          <div className="p-5 pt-4">
            <PunchFlow
              key={s.next_action}
              action={s.next_action}
              onSubmit={(image, key) =>
                apiUpload<PunchResult>("/me/attendance/punch", { action: s.next_action! }, image, idempotencyHeader(key))
              }
              onDone={onDone}
            />
          </div>
        </Panel>
      ) : (
        <Panel>
          <EmptyState
            icon={<CalendarCheck2 aria-hidden />}
            title={s.state === "completed" ? "Attendance for today is complete" : "No punch is possible right now"}
            description={
              s.state === "completed" && s.today_session
                ? `You punched in at ${formatTime(s.today_session.punch_in_at)} and out at ${formatTime(s.today_session.punch_out_at)}, ${formatDuration(s.today_session.duration_minutes)} in total.`
                : s.message
            }
            action={
              <Button asChild>
                <Link to="/attendance/history">
                  <History aria-hidden />
                  View my history
                </Link>
              </Button>
            }
          />
        </Panel>
      )}
    </div>
  );
}
