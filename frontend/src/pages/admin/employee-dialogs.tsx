import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { ApiError, apiSend } from "../../lib/api";
import type { Employee } from "../../lib/types";
import { aadhaarField, nameField } from "../../lib/validation";
import { Button } from "../../components/ui/button";
import { ConfirmDialog, Dialog } from "../../components/ui/dialog";
import { Field, FormError } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Checkbox } from "../../components/ui/misc";
import { useToast } from "../../components/Toast";

const schema = z.object({ name: nameField, aadhaar: aadhaarField, clearAadhaar: z.boolean() });
type Values = z.input<typeof schema>;
type Output = z.output<typeof schema>;

/** Edit ordinary details. Face data is not affected by anything here. */
export function EmployeeEditDialog({ employee, open, onOpenChange }: { employee: Employee; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(schema),
    defaultValues: { name: employee.name, aadhaar: "", clearAadhaar: false },
  });
  const { errors, isSubmitting } = form.formState;
  const clear = form.watch("clearAadhaar");

  useEffect(() => {
    if (open) {
      form.reset({ name: employee.name, aadhaar: "", clearAadhaar: false });
      setError(null);
    }
  }, [open, employee, form]);

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    const body: Record<string, string> = { name: values.name };
    if (values.clearAadhaar) body.aadhaar = "";
    else if (values.aadhaar) body.aadhaar = values.aadhaar;
    try {
      await apiSend<Employee>("PATCH", `/employees/${employee.id}`, body);
      await queryClient.invalidateQueries({ queryKey: ["employees"] });
      await queryClient.invalidateQueries({ queryKey: ["employee", employee.id] });
      toast.success("Employee details saved.");
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) form.setError(field as keyof Values, { message });
        setError(err.message);
      } else setError("The changes could not be saved.");
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${employee.emp_code}`}
      description="Employee IDs cannot be changed. The registered face is kept."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={isSubmitting} onClick={() => void submit()} icon={<Save aria-hidden />}>
            Save changes
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Full name" error={errors.name?.message}>
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="off" {...form.register("name")} />}
        </Field>
        <Field
          label="Aadhaar number"
          optional
          error={errors.aadhaar?.message}
          hint={employee.aadhaar_masked ? `On file: ${employee.aadhaar_masked}. Leave blank to keep it.` : "Not on file. Stored only as a keyed hash and the last 4 digits."}
        >
          {(id, d, invalid) => (
            <Input id={id} aria-describedby={d} invalid={invalid} inputMode="numeric" autoComplete="off" placeholder="12 digits" disabled={clear} {...form.register("aadhaar")} />
          )}
        </Field>
        {employee.aadhaar_masked && (
          <Checkbox id="clear-aadhaar" checked={clear} onCheckedChange={(v) => form.setValue("clearAadhaar", v)} label="Remove the Aadhaar number from this record" />
        )}
        <FormError message={error} />
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Deactivate (keeps history, blocks new punches) or reactivate, after confirmation. */
export function StatusToggleDialog({ employee, open, onOpenChange }: { employee: Employee; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const deactivating = employee.status === "active";
  const mutation = useMutation({
    mutationFn: () => apiSend<Employee>("PATCH", `/employees/${employee.id}`, { status: deactivating ? "inactive" : "active" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["employees"] });
      await queryClient.invalidateQueries({ queryKey: ["employee", employee.id] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(deactivating ? `${employee.name} deactivated.` : `${employee.name} reactivated.`);
      onOpenChange(false);
    },
    onError: (err: Error) => toast.error(err.message),
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={deactivating ? `Deactivate ${employee.name}?` : `Reactivate ${employee.name}?`}
      description={
        deactivating ? (
          <>
            They will not be able to punch in. Their attendance history, photo and face data are kept, and an open session can still be closed.
            {employee.account && " Their sign-in account stays as it is; deactivate it on the User accounts page if needed."}
          </>
        ) : (
          "They will be able to record attendance again."
        )
      }
      confirmLabel={deactivating ? "Deactivate" : "Reactivate"}
      tone={deactivating ? "danger" : "primary"}
      loading={mutation.isPending}
      onConfirm={() => mutation.mutate()}
    />
  );
}
