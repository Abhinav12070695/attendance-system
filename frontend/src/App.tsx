import { Suspense, lazy, useEffect, type ComponentType } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, ServerCrash } from "lucide-react";
import { useAuth } from "./auth/AuthContext";
import { apiGet } from "./lib/api";
import { setAppTimezone } from "./lib/format";
import { AppShell } from "./components/layout/AppShell";
import { Ambient } from "./components/layout/Brand";
import { Button } from "./components/ui/button";
import { Spinner } from "./components/ui/misc";
import { LoginPage } from "./pages/auth/LoginPage";
import { SetupPage } from "./pages/auth/SetupPage";
import { ProfilePage } from "./pages/ProfilePage";
import { NotFoundPage } from "./pages/NotFoundPage";

// Pages load on demand: employees never download the administrator pages (or the chart
// library), and the first screen appears sooner on slow mobile connections.
const page = <K extends string>(loader: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => loader().then((m) => ({ default: m[name] })));
const DashboardPage = page(() => import("./pages/admin/DashboardPage"), "DashboardPage");
const EmployeesPage = page(() => import("./pages/admin/EmployeesPage"), "EmployeesPage");
const EmployeeWizard = page(() => import("./pages/admin/EmployeeWizard"), "EmployeeWizard");
const EmployeeDetailPage = page(() => import("./pages/admin/EmployeeDetailPage"), "EmployeeDetailPage");
const AttendanceRecordsPage = page(() => import("./pages/admin/AttendanceRecordsPage"), "AttendanceRecordsPage");
const PunchStationPage = page(() => import("./pages/admin/PunchStationPage"), "PunchStationPage");
const ReportsPage = page(() => import("./pages/admin/ReportsPage"), "ReportsPage");
const UsersPage = page(() => import("./pages/admin/UsersPage"), "UsersPage");
const SettingsPage = page(() => import("./pages/admin/SettingsPage"), "SettingsPage");
const MyDashboardPage = page(() => import("./pages/employee/MyDashboardPage"), "MyDashboardPage");
const MarkAttendancePage = page(() => import("./pages/employee/MarkAttendancePage"), "MarkAttendancePage");
const MyHistoryPage = page(() => import("./pages/employee/MyHistoryPage"), "MyHistoryPage");

function FullScreenMessage({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="glass max-w-sm rounded-panel p-7 text-center">
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-tile bg-danger/12 text-danger ring-1 ring-inset ring-danger/30">
          <ServerCrash className="size-5" aria-hidden />
        </div>
        <h1 className="text-base font-semibold text-ink">{title}</h1>
        <p className="mt-1 text-sm text-muted">{message}</p>
        {onRetry && (
          <Button className="mt-5" onClick={onRetry} icon={<RotateCw aria-hidden />}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}

function AdminRoutes() {
  return (
    <Routes>
      <Route path="/" element={<DashboardPage />} />
      <Route path="/employees" element={<EmployeesPage />} />
      <Route path="/employees/new" element={<EmployeeWizard />} />
      <Route path="/employees/:id" element={<EmployeeDetailPage />} />
      <Route path="/attendance" element={<AttendanceRecordsPage />} />
      <Route path="/attendance/station" element={<PunchStationPage />} />
      <Route path="/reports" element={<ReportsPage />} />
      <Route path="/users" element={<UsersPage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

function EmployeeRoutes() {
  return (
    <Routes>
      <Route path="/" element={<MyDashboardPage />} />
      <Route path="/attendance/mark" element={<MarkAttendancePage />} />
      <Route path="/attendance/history" element={<MyHistoryPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/login" element={<Navigate to="/" replace />} />
      {/* Administrator pages are not part of the employee app (the API refuses them too). */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export default function App() {
  const { state, isAdmin, retryRestore } = useAuth();

  const meta = useQuery({
    queryKey: ["meta"],
    queryFn: () => apiGet<{ timezone: string; max_upload_mb: number; anti_spoofing: boolean }>("/meta"),
    staleTime: Infinity,
  });
  useEffect(() => {
    if (meta.data?.timezone) setAppTimezone(meta.data.timezone);
  }, [meta.data]);

  const setup = useQuery({
    queryKey: ["setup-status"],
    queryFn: () => apiGet<{ setup_required: boolean }>("/auth/setup-status"),
    enabled: state.status === "signed-out",
    retry: 1,
  });

  let content;
  if (state.status === "loading") content = <Spinner label="Restoring your session" />;
  else if (state.status === "unreachable")
    content = <FullScreenMessage title="Cannot reach the server" message={state.message} onRetry={retryRestore} />;
  else if (state.status === "signed-out") {
    if (setup.isPending) content = <Spinner label="Connecting" />;
    else if (setup.isError)
      content = <FullScreenMessage title="Cannot reach the server" message={setup.error.message} onRetry={() => void setup.refetch()} />;
    else if (setup.data?.setup_required) content = <SetupPage />;
    else content = <LoginPage notice={state.reason} />;
  } else {
    content = (
      <AppShell>
        <Suspense fallback={<Spinner label="Loading" />}>{isAdmin ? <AdminRoutes /> : <EmployeeRoutes />}</Suspense>
      </AppShell>
    );
  }

  return (
    <>
      <Ambient />
      {content}
    </>
  );
}
