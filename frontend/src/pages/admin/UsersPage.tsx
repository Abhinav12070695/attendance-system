import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Link2, MoreHorizontal, Pencil, Power, Save, UserCog, UserPlus } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { ApiError, apiGet, apiSend } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { Employee, Paged, Role, User } from "../../lib/types";
import { emailField, nameField, passwordField, usernameField } from "../../lib/validation";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ConfirmDialog, Dialog } from "../../components/ui/dialog";
import { Field, FormError } from "../../components/ui/field";
import { Input, PasswordInput, SearchInput, Select } from "../../components/ui/input";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from "../../components/ui/menu";
import { Avatar, EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";
import { MobileList, Pagination, Table, Td, Th, Tr } from "../../components/ui/table";
import { PasswordMeter } from "../../components/PasswordMeter";
import { useToast } from "../../components/Toast";

const PAGE_SIZE = 20;

const baseSchema = z.object({
  username: z.string(),
  full_name: nameField,
  email: emailField,
  role: z.enum(["admin", "user"]),
  employee_id: z.string(),
  password: z.string(),
});

function makeSchema(editing: boolean) {
  return baseSchema
    .extend({ username: editing ? z.string() : usernameField, password: editing ? z.union([z.literal(""), passwordField]) : passwordField })
    .refine((v) => !(v.role === "admin" && v.employee_id), { message: "Administrator accounts cannot be linked to an employee.", path: ["employee_id"] });
}
type Values = z.input<typeof baseSchema>;

function UserDialog({ user, open, onOpenChange }: { user: User | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const editing = !!user;
  const { user: me } = useAuth();
  const isSelf = editing && me?.id === user!.id;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const schema = useMemo(() => makeSchema(editing), [editing]);
  const form = useForm<Values>({ resolver: zodResolver(schema) });
  const { errors, isSubmitting } = form.formState;
  const role = form.watch("role");

  // Employees that can be linked: those without an account, plus this user's own employee.
  const employees = useQuery({
    queryKey: ["employees", { linkable: true }],
    queryFn: () => apiGet<Paged<Employee>>("/employees", { page_size: 100, sort: "name" }),
    enabled: open,
  });
  const options = (employees.data?.items ?? []).filter((e) => !e.account || e.account.id === user?.id);

  useEffect(() => {
    if (!open) return;
    setError(null);
    form.reset({
      username: user?.username ?? "",
      full_name: user?.full_name ?? "",
      email: user?.email ?? "",
      role: user?.role ?? "user",
      employee_id: user?.employee?.id ?? "",
      password: "",
    });
  }, [open, user, form]);

  const submit = form.handleSubmit(async (raw) => {
    setError(null);
    const values = schema.parse(raw);
    try {
      if (editing) {
        const body: Record<string, unknown> = { full_name: values.full_name, email: values.email };
        // Only send what changed: role and link changes sign the person out everywhere.
        if ((user!.employee?.id ?? "") !== values.employee_id) body.employee_id = values.employee_id;
        if (!isSelf && values.role !== user!.role) body.role = values.role;
        if (values.password) body.password = values.password;
        await apiSend<User>("PATCH", `/users/${user!.id}`, body);
        toast.success(`Account ${user!.username} saved.`);
      } else {
        await apiSend<User>("POST", "/users", {
          username: values.username,
          full_name: values.full_name,
          email: values.email || null,
          role: values.role,
          password: values.password,
          employee_id: values.employee_id || null,
        });
        toast.success(`Account ${values.username} created.`);
      }
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      void queryClient.invalidateQueries({ queryKey: ["employees"] });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) {
        for (const [field, message] of Object.entries(err.fieldErrors)) form.setError(field as keyof Values, { message });
        setError(err.message);
      } else setError("The account could not be saved.");
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? `Edit ${user!.username}` : "Add account"}
      description={editing ? "Changing the role, password or employee link signs this person out everywhere." : "Employees sign in to punch in and see their own records. Administrators manage everything."}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={isSubmitting} onClick={() => void submit()} icon={editing ? <Save aria-hidden /> : <UserPlus aria-hidden />}>
            {editing ? "Save changes" : "Create account"}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Username" error={errors.username?.message} hint={editing ? "Usernames cannot be changed." : "Lowercase letters, digits, '.', '_' or '-'."}>
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} disabled={editing} autoComplete="off" {...form.register("username")} />}
        </Field>
        <Field label="Full name" error={errors.full_name?.message}>
          {(id, d, invalid) => <Input id={id} aria-describedby={d} invalid={invalid} autoComplete="off" {...form.register("full_name")} />}
        </Field>
        <Field label="Email" optional error={errors.email?.message} className="sm:col-span-2">
          {(id, d, invalid) => <Input id={id} type="email" aria-describedby={d} invalid={invalid} autoComplete="off" {...form.register("email")} />}
        </Field>
        <Field label="Role" hint={isSelf ? "You cannot change your own role." : role === "admin" ? "Full access to every page." : "Own dashboard, punches and history only."}>
          {(id, d) => (
            <Select id={id} aria-describedby={d} disabled={isSelf} {...form.register("role")}>
              <option value="user">Employee</option>
              <option value="admin">Administrator</option>
            </Select>
          )}
        </Field>
        <Field label="Employee record" error={errors.employee_id?.message} hint={role === "admin" ? "Administrators are not linked." : "The person whose attendance this account records."}>
          {(id, d, invalid) => (
            <Select id={id} aria-describedby={d} invalid={invalid} disabled={role === "admin" || employees.isPending} {...form.register("employee_id")}>
              <option value="">{employees.isPending ? "Loading…" : "Not linked"}</option>
              {options.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.emp_code}){e.status === "inactive" ? ", inactive" : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={editing ? "New password" : "Password"}
          optional={editing}
          error={errors.password?.message}
          hint={editing ? "Leave blank to keep the current password." : <PasswordMeter value={form.watch("password") ?? ""} />}
          className="sm:col-span-2"
        >
          {(id, d, invalid) => <PasswordInput id={id} aria-describedby={d} invalid={invalid} autoComplete="new-password" {...form.register("password")} />}
        </Field>
        <div className="sm:col-span-2">
          <FormError message={error} />
        </div>
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

function ActiveToggle({ user, onClose }: { user: User; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const deactivating = user.is_active;
  const mutation = useMutation({
    mutationFn: () => apiSend<User>("PATCH", `/users/${user.id}`, { is_active: !user.is_active }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["users"] });
      toast.success(deactivating ? `${user.username} can no longer sign in.` : `${user.username} can sign in again.`);
      onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={deactivating ? `Deactivate ${user.username}?` : `Reactivate ${user.username}?`}
      description={deactivating ? "They are signed out at once and cannot sign in. Attendance records are not affected." : "They will be able to sign in again with their existing password."}
      confirmLabel={deactivating ? "Deactivate" : "Reactivate"}
      tone={deactivating ? "danger" : "primary"}
      loading={mutation.isPending}
      onConfirm={() => mutation.mutate()}
    />
  );
}

function RoleBadge({ role }: { role: Role }) {
  return role === "admin" ? <Badge tone="violet">Administrator</Badge> : <Badge tone="accent">Employee</Badge>;
}

export function UsersPage() {
  const { user: me } = useAuth();
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("");
  const [active, setActive] = useState("");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<{ user: User | null } | null>(null);
  const [toggling, setToggling] = useState<User | null>(null);
  const debounced = useDebounced(search);
  useEffect(() => setPage(1), [debounced, role, active]);

  const query = useQuery({
    queryKey: ["users", { search: debounced, role, active, page }],
    queryFn: () => apiGet<Paged<User>>("/users", { search: debounced, role, is_active: active, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const rows = query.data?.items ?? [];
  const filtered = !!(debounced || role || active);

  const actions = (u: User) => (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.username}`}>
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownItem icon={<Pencil aria-hidden />} onSelect={() => setDialog({ user: u })}>
          Edit {u.username}
        </DropdownItem>
        {u.id !== me?.id && (
          <DropdownItem icon={<Power aria-hidden />} tone={u.is_active ? "danger" : undefined} onSelect={() => setToggling(u)}>
            {u.is_active ? "Deactivate" : "Reactivate"}
          </DropdownItem>
        )}
      </DropdownContent>
    </DropdownMenu>
  );

  return (
    <div>
      <PageHeader
        title="User accounts"
        description="Who can sign in. Link employee accounts to their employee record so they can punch in themselves."
        actions={
          <Button variant="primary" onClick={() => setDialog({ user: null })} icon={<UserPlus aria-hidden />} className="w-full xs:w-auto">
            Add account
          </Button>
        }
      />
      <Panel>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[1fr_170px_170px]">
          <SearchInput value={search} onChange={setSearch} label="Search accounts" placeholder="Username, name or email" />
          <Select aria-label="Filter by role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">All roles</option>
            <option value="admin">Administrators</option>
            <option value="user">Employees</option>
          </Select>
          <Select aria-label="Filter by status" value={active} onChange={(e) => setActive(e.target.value)}>
            <option value="">Any status</option>
            <option value="true">Active</option>
            <option value="false">Deactivated</option>
          </Select>
        </div>
        <div className="border-t border-white/10">
          {query.isPending ? (
            <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : query.isError ? (
            <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState icon={<UserCog aria-hidden />} title={filtered ? "No accounts match" : "No accounts yet"} description={filtered ? "Try a different search or filter." : undefined} />
          ) : (
            <>
              <Table label="User accounts" className="hidden md:block">
                <thead>
                  <tr>
                    <Th>Account</Th>
                    <Th>Role</Th>
                    <Th>Employee record</Th>
                    <Th>Status</Th>
                    <Th>Last sign-in</Th>
                    <Th className="w-12">
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((u) => (
                    <Tr key={u.id}>
                      <Td>
                        <div className="flex items-center gap-3">
                          <Avatar name={u.full_name} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink">
                              {u.full_name} {u.id === me?.id && <span className="text-xs font-medium text-subtle">(you)</span>}
                            </p>
                            <p className="truncate text-xs text-muted">
                              {u.username}
                              {u.email ? `, ${u.email}` : ""}
                            </p>
                          </div>
                        </div>
                      </Td>
                      <Td>
                        <RoleBadge role={u.role} />
                      </Td>
                      <Td className="text-muted">
                        {u.employee ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Link2 className="size-3.5 text-accent-ink" aria-hidden />
                            {u.employee.name} ({u.employee.emp_code})
                          </span>
                        ) : u.role === "user" ? (
                          <span className="text-warning">Not linked</span>
                        ) : (
                          <span className="text-subtle">—</span>
                        )}
                      </Td>
                      <Td>{u.is_active ? <Badge tone="success" dot>Active</Badge> : <Badge tone="neutral" dot>Deactivated</Badge>}</Td>
                      <Td className="whitespace-nowrap text-muted">{u.last_login_at ? formatDateTime(u.last_login_at) : "Never"}</Td>
                      <Td>{actions(u)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <MobileList label="User accounts">
                {rows.map((u) => (
                  <li key={u.id} className="flex items-center gap-3 px-4 py-3">
                    <Avatar name={u.full_name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{u.full_name}</p>
                      <p className="truncate text-xs text-muted">{u.username}</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <RoleBadge role={u.role} />
                        {!u.is_active && <Badge>Deactivated</Badge>}
                        {u.role === "user" && !u.employee && <Badge tone="warning">Not linked</Badge>}
                      </div>
                    </div>
                    {actions(u)}
                  </li>
                ))}
              </MobileList>
            </>
          )}
        </div>
        {query.data && query.data.total > 0 && <Pagination page={page} pageSize={PAGE_SIZE} total={query.data.total} onPage={setPage} noun="accounts" />}
      </Panel>
      <p className="mt-3 flex items-start gap-2 text-[12.5px] text-subtle">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        Passwords are stored only as bcrypt hashes. At least one active administrator must always remain.
      </p>
      {dialog && <UserDialog user={dialog.user} open onOpenChange={(o) => !o && setDialog(null)} />}
      {toggling && <ActiveToggle user={toggling} onClose={() => setToggling(null)} />}
    </div>
  );
}
