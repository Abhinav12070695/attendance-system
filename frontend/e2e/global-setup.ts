import { request, type FullConfig } from "@playwright/test";

export const ADMIN = {
  username: process.env.E2E_ADMIN_USER || "e2e-admin",
  password: process.env.E2E_ADMIN_PASSWORD || "E2eAdminPass#2026",
};
/** Employee account linked to E2E-001 (created here if missing). */
export const WORKER = { username: "e2e-worker", password: "E2eWorkerPass#2026" };

/**
 * Ensures an administrator, three E2E- employees and a linked employee account exist.
 * Employees are created WITHOUT faces: the suite never uses real photographs. Face matching
 * itself is covered by the backend tests and the manual procedure in the README.
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL as string;
  const api = await request.newContext({ baseURL, ignoreHTTPSErrors: true });

  const health = await api.get("/api/health");
  if (!health.ok()) throw new Error(`Backend not reachable through ${baseURL}/api (HTTP ${health.status()}). Start it first.`);

  const status = await (await api.get("/api/auth/setup-status")).json();
  if (status.setup_required) {
    const setup = await api.post("/api/auth/setup", { data: { ...ADMIN, full_name: "E2E Administrator" } });
    if (!setup.ok()) throw new Error(`First-run setup failed: ${await setup.text()}`);
  }
  const login = await api.post("/api/auth/login", { data: ADMIN });
  if (!login.ok()) {
    throw new Error(
      `Cannot sign in as ${ADMIN.username}. On a database that already has an administrator, set E2E_ADMIN_USER and E2E_ADMIN_PASSWORD.`,
    );
  }
  const headers = { Authorization: `Bearer ${(await login.json()).access_token}` };

  // Idempotent seed data (409 = already exists).
  const ids: Record<string, string> = {};
  for (const [code, name] of [
    ["E2E-001", "Anjali Ramakrishnan Venkataraman"],
    ["E2E-002", "Rahul Verma"],
    ["E2E-003", "Meena Subramanian"],
  ]) {
    await api.post("/api/employees", { headers, data: { emp_code: code, name } });
    const found = await (await api.get(`/api/employees?search=${code}`, { headers })).json();
    ids[code] = found.items.find((e: { emp_code: string }) => e.emp_code === code).id;
  }
  await api.post("/api/users", {
    headers,
    data: { ...WORKER, full_name: "Anjali Ramakrishnan Venkataraman", role: "user", employee_id: ids["E2E-001"] },
  });
  await api.dispose();
}
