import { useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { KeyRound, LogOut } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { ApiError, apiSend } from "../lib/api";
import { formatDate, formatDateTime } from "../lib/format";
import type { TokenResponse } from "../lib/types";
import { passwordField } from "../lib/validation";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Field, FormError } from "../components/ui/field";
import { PasswordInput } from "../components/ui/input";
import { Avatar, PageHeader } from "../components/ui/misc";
import { Panel, PanelHeader } from "../components/ui/panel";
import { PasswordMeter } from "../components/PasswordMeter";
import { useToast } from "../components/Toast";

const schema = z
  .object({ current_password: z.string().min(1, "Enter your current password."), password: passwordField, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The passwords do not match.", path: ["confirm"] })
  .refine((v) => v.password !== v.current_password, { message: "Choose a password different from the current one.", path: ["password"] });
type Values = z.infer<typeof schema>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-3 xs:flex-row xs:items-center xs:justify-between xs:gap-4">
      <dt className="text-[13px] text-subtle">{label}</dt>
      <dd className="text-sm font-medium text-ink xs:text-right">{children}</dd>
    </div>
  );
}

export function ProfilePage() {
  const { user, startSession, logout } = useAuth();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { current_password: "", password: "", confirm: "" } });
  const { errors, isSubmitting } = form.formState;

  if (!user) return null;

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const response = await apiSend<TokenResponse>("POST", "/auth/change-password", {
        current_password: values.current_password,
        new_password: values.password,
      });
      startSession(response);
      form.reset();
      toast.success("Password changed. Other devices have been signed out.");
    } catch (err) {
      if (err instanceof ApiError) {
        const map: Record<string, keyof Values> = { current_password: "current_password", new_password: "password" };
        let placed = false;
        for (const [field, message] of Object.entries(err.fieldErrors)) {
          if (map[field]) {
            form.setError(map[field], { message });
            placed = true;
          }
        }
        if (!placed) setError(err.message);
      } else setError("The password could not be changed. Try again.");
    }
  });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Profile" description="Your account details and password." />
      <div className="grid gap-4 lg:grid-cols-[1fr_1.1fr]">
        <Panel>
          <div className="flex items-center gap-4 p-5">
            <Avatar name={user.full_name} photoPath={user.employee ? `/employees/${user.employee.id}/photo` : null} size="lg" />
            <div className="min-w-0">
              <p className="truncate text-lg font-bold tracking-tight">{user.full_name}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <Badge tone={user.role === "admin" ? "violet" : "accent"}>{user.role === "admin" ? "Administrator" : "Employee"}</Badge>
              </div>
            </div>
          </div>
          <dl className="divide-y divide-white/[0.07] border-t border-white/10 px-5">
            <Row label="Username">{user.username}</Row>
            <Row label="Email">{user.email ?? "Not set"}</Row>
            {user.employee && (
              <Row label="Employee record">
                {user.employee.name} ({user.employee.emp_code})
              </Row>
            )}
            <Row label="Account created">{formatDate(user.created_at)}</Row>
            <Row label="Last sign-in">{formatDateTime(user.last_login_at)}</Row>
          </dl>
          <div className="border-t border-white/10 p-4">
            <Button variant="ghost" className="text-danger hover:text-danger" icon={<LogOut aria-hidden />} onClick={() => void logout()}>
              Sign out of this device
            </Button>
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Change password" description="Changing it signs you out on every other device." />
          <form onSubmit={submit} noValidate className="space-y-4 p-5">
            <Field label="Current password" error={errors.current_password?.message}>
              {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="current-password" {...form.register("current_password")} />}
            </Field>
            <Field label="New password" error={errors.password?.message} hint={<PasswordMeter value={form.watch("password")} />}>
              {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...form.register("password")} />}
            </Field>
            <Field label="Confirm new password" error={errors.confirm?.message}>
              {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...form.register("confirm")} />}
            </Field>
            <FormError message={error} />
            <Button type="submit" variant="primary" loading={isSubmitting} icon={<KeyRound aria-hidden />}>
              Change password
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
