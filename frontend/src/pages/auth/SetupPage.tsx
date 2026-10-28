import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { ApiError, apiSend } from "../../lib/api";
import type { TokenResponse } from "../../lib/types";
import { nameField, passwordField, usernameField } from "../../lib/validation";
import { Button } from "../../components/ui/button";
import { Field, FormError } from "../../components/ui/field";
import { Input, PasswordInput } from "../../components/ui/input";
import { PasswordMeter } from "../../components/PasswordMeter";
import { AuthLayout } from "./AuthLayout";

const schema = z
  .object({ full_name: nameField, username: usernameField, password: passwordField, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The passwords do not match.", path: ["confirm"] });
type Values = z.input<typeof schema>;
type Output = z.output<typeof schema>;

export function SetupPage() {
  const { startSession } = useAuth();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values, unknown, Output>({ resolver: zodResolver(schema), defaultValues: { full_name: "", username: "", password: "", confirm: "" } });
  const { errors, isSubmitting } = form.formState;
  const password = form.watch("password");

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      const response = await apiSend<TokenResponse>("POST", "/auth/setup", {
        full_name: values.full_name,
        username: values.username,
        password: values.password,
      });
      startSession(response);
    } catch (err) {
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) form.setError(field as keyof Values, { message });
        setError(err.message);
        if (err.code === "SETUP_COMPLETE") void queryClient.invalidateQueries({ queryKey: ["setup-status"] });
      } else setError("Setup failed. Try again.");
    }
  });

  return (
    <AuthLayout title="Create the administrator account" subtitle="No administrator exists yet. This account will manage employees, accounts and attendance.">
      <form onSubmit={submit} noValidate className="space-y-4 short:space-y-3">
        <Field label="Full name" error={errors.full_name?.message}>
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoFocus autoComplete="name" {...form.register("full_name")} />}
        </Field>
        <Field label="Username" error={errors.username?.message} hint="Lowercase letters, digits, '.', '_' or '-'.">
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="username" {...form.register("username")} />}
        </Field>
        <Field label="Password" error={errors.password?.message} hint={<PasswordMeter value={password} />}>
          {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...form.register("password")} />}
        </Field>
        <Field label="Confirm password" error={errors.confirm?.message}>
          {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...form.register("confirm")} />}
        </Field>
        <FormError message={error} />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={isSubmitting} icon={<ShieldCheck aria-hidden />}>
          Create administrator
        </Button>
      </form>
    </AuthLayout>
  );
}
