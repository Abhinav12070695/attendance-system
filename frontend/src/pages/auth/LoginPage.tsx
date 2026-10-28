import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { LogIn } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { ApiError } from "../../lib/api";
import { Button } from "../../components/ui/button";
import { Field, FormError } from "../../components/ui/field";
import { Input, PasswordInput } from "../../components/ui/input";
import { AuthLayout } from "./AuthLayout";

const schema = z.object({
  username: z.string().trim().min(1, "Enter your username."),
  password: z.string().min(1, "Enter your password."),
});
type Values = z.infer<typeof schema>;

export function LoginPage({ notice }: { notice?: string }) {
  const { login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { username: "", password: "" } });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await login(values.username, values.password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed. Try again.");
    }
  });

  return (
    <AuthLayout title="Sign in" subtitle="Use the account your administrator created for you.">
      {notice && !error && (
        <p role="status" className="mb-4 rounded-control border border-warning/30 bg-warning/10 px-3 py-2 text-[13px] text-warning">
          {notice}
        </p>
      )}
      <form onSubmit={submit} noValidate className="space-y-4 short:space-y-3">
        <Field label="Username" error={errors.username?.message}>
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="username" autoFocus {...form.register("username")} />}
        </Field>
        <Field label="Password" error={errors.password?.message}>
          {(id, d, invalid) => (
            <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="current-password" {...form.register("password")} />
          )}
        </Field>
        <FormError message={error} />
        <Button type="submit" variant="primary" className="w-full short:h-10" size="lg" loading={isSubmitting} icon={<LogIn aria-hidden />}>
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
