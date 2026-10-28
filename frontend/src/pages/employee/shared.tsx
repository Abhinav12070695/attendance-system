import { useQuery } from "@tanstack/react-query";
import { Link2Off } from "lucide-react";
import { ApiError, apiGet } from "../../lib/api";
import type { DayStatus } from "../../lib/types";
import { EmptyState, ErrorState } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";

export const ME_STATUS_KEY = ["me", "status"] as const;

export function useMyStatus() {
  return useQuery({
    queryKey: ME_STATUS_KEY,
    queryFn: () => apiGet<DayStatus>("/me/attendance/status"),
    staleTime: 0,
    refetchInterval: 60_000,
  });
}

/** Explains why the page is empty when the account has no employee record, or the load failed. */
export function StatusProblem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && error.code === "NO_EMPLOYEE_LINK") {
    return (
      <Panel>
        <EmptyState
          icon={<Link2Off aria-hidden />}
          title="Your account is not linked to an employee"
          description="Attendance is recorded against an employee record. Ask an administrator to link your account on the User accounts page."
        />
      </Panel>
    );
  }
  return (
    <Panel>
      <ErrorState message={error instanceof ApiError ? error.message : "Could not load your attendance."} onRetry={onRetry} />
    </Panel>
  );
}

export function scheduledMinutes(start: string | null, end: string | null): number {
  if (!start || !end) return 480;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return Math.max(eh * 60 + em - (sh * 60 + sm), 60);
}
