import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Eye, MoreHorizontal, Pencil, Power, ScanFace, UserPlus, UsersRound } from "lucide-react";
import { apiGet } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useDebounced } from "../../lib/hooks";
import type { Employee, Paged } from "../../lib/types";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Select, SearchInput } from "../../components/ui/input";
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from "../../components/ui/menu";
import { Avatar, EmptyState, ErrorState, PageHeader, Skeleton } from "../../components/ui/misc";
import { Panel } from "../../components/ui/panel";
import { MobileList, Pagination, SortTh, Table, Td, Th, Tr } from "../../components/ui/table";
import { EmployeeEditDialog, StatusToggleDialog } from "./employee-dialogs";

type Sort = "emp_code" | "name" | "created_at" | "status";
const PAGE_SIZE = 20;

export function FaceBadge({ employee }: { employee: Employee }) {
  return employee.has_face ? (
    <Badge tone="success">
      <ScanFace className="size-3.5" aria-hidden />
      Registered
    </Badge>
  ) : (
    <Badge tone="warning">Not registered</Badge>
  );
}

export function StatusBadge({ status }: { status: Employee["status"] }) {
  return status === "active" ? (
    <Badge tone="accent" dot>
      Active
    </Badge>
  ) : (
    <Badge tone="neutral" dot>
      Inactive
    </Badge>
  );
}

function RowActions({ employee, onEdit, onToggle }: { employee: Employee; onEdit: () => void; onToggle: () => void }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${employee.name}`} onClick={(e) => e.stopPropagation()}>
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownItem icon={<Eye aria-hidden />} onSelect={() => navigate(`/employees/${employee.id}`)}>
          View details
        </DropdownItem>
        <DropdownItem icon={<Pencil aria-hidden />} onSelect={onEdit}>
          Edit details
        </DropdownItem>
        <DropdownItem icon={<Power aria-hidden />} onSelect={onToggle} tone={employee.status === "active" ? "danger" : undefined}>
          {employee.status === "active" ? "Deactivate" : "Reactivate"}
        </DropdownItem>
      </DropdownContent>
    </DropdownMenu>
  );
}

export function EmployeesPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [face, setFace] = useState("");
  const [sort, setSort] = useState<Sort>("emp_code");
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [toggling, setToggling] = useState<Employee | null>(null);
  const debounced = useDebounced(search);
  useEffect(() => setPage(1), [debounced, status, face, sort, order]);

  const query = useQuery({
    queryKey: ["employees", { search: debounced, status, face, sort, order, page }],
    queryFn: () => apiGet<Paged<Employee>>("/employees", { search: debounced, status, face, sort, order, page, page_size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const rows = query.data?.items ?? [];
  const filtered = !!(debounced || status || face);

  const onSort = (field: Sort) => {
    if (field === sort) setOrder(order === "asc" ? "desc" : "asc");
    else {
      setSort(field);
      setOrder(field === "created_at" ? "desc" : "asc");
    }
  };

  return (
    <div>
      <PageHeader
        title="Employees"
        description="Field workers, their photos and face registration. Deactivating keeps all history."
        actions={
          <Button asChild variant="primary" className="w-full xs:w-auto">
            <Link to="/employees/new">
              <UserPlus aria-hidden />
              Register employee
            </Link>
          </Button>
        }
      />
      <Panel>
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[1fr_170px_190px]">
          <SearchInput value={search} onChange={setSearch} label="Search employees" placeholder="Employee ID or name" />
          <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
          <Select aria-label="Filter by face registration" value={face} onChange={(e) => setFace(e.target.value)}>
            <option value="">Any face status</option>
            <option value="registered">Face registered</option>
            <option value="missing">Face not registered</option>
          </Select>
        </div>
        <div className="border-t border-white/10">
          {query.isPending ? (
            <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : query.isError ? (
            <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<UsersRound aria-hidden />}
              title={filtered ? "No employees match" : "No employees registered yet"}
              description={filtered ? "Try another search or clear the filters." : "Register the first field worker to start recording attendance."}
              action={
                !filtered && (
                  <Button asChild variant="primary">
                    <Link to="/employees/new">
                      <UserPlus aria-hidden />
                      Register employee
                    </Link>
                  </Button>
                )
              }
            />
          ) : (
            <>
              <Table label="Employees" className="hidden md:block">
                <thead>
                  <tr>
                    <SortTh label="Employee" field="name" sort={sort} order={order} onSort={onSort} />
                    <SortTh label="Employee ID" field="emp_code" sort={sort} order={order} onSort={onSort} />
                    <Th>Face</Th>
                    <Th>Sign-in account</Th>
                    <SortTh label="Status" field="status" sort={sort} order={order} onSort={onSort} />
                    <SortTh label="Registered" field="created_at" sort={sort} order={order} onSort={onSort} />
                    <Th className="w-12">
                      <span className="sr-only">Actions</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => (
                    <Tr key={e.id} onClick={() => navigate(`/employees/${e.id}`)}>
                      <Td>
                        <Link to={`/employees/${e.id}`} className="flex items-center gap-3" onClick={(ev) => ev.stopPropagation()}>
                          <Avatar name={e.name} photoPath={e.has_photo ? `/employees/${e.id}/photo` : null} version={e.updated_at} size="sm" />
                          <span className="font-semibold text-ink hover:underline">{e.name}</span>
                        </Link>
                      </Td>
                      <Td className="font-medium text-muted">{e.emp_code}</Td>
                      <Td>
                        <FaceBadge employee={e} />
                      </Td>
                      <Td className="text-muted">{e.account ? e.account.username : <span className="text-subtle">None</span>}</Td>
                      <Td>
                        <StatusBadge status={e.status} />
                      </Td>
                      <Td className="text-muted">{formatDate(e.created_at)}</Td>
                      <Td onClick={(ev) => ev.stopPropagation()}>
                        <RowActions employee={e} onEdit={() => setEditing(e)} onToggle={() => setToggling(e)} />
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <MobileList label="Employees">
                {rows.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-4 py-3">
                    <Link to={`/employees/${e.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                      <Avatar name={e.name} photoPath={e.has_photo ? `/employees/${e.id}/photo` : null} version={e.updated_at} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-ink">{e.name}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-muted">{e.emp_code}</span>
                          <StatusBadge status={e.status} />
                          {!e.has_face && <Badge tone="warning">No face</Badge>}
                        </span>
                      </span>
                    </Link>
                    <RowActions employee={e} onEdit={() => setEditing(e)} onToggle={() => setToggling(e)} />
                  </li>
                ))}
              </MobileList>
            </>
          )}
        </div>
        {query.data && query.data.total > 0 && <Pagination page={page} pageSize={PAGE_SIZE} total={query.data.total} onPage={setPage} noun="employees" />}
      </Panel>
      {editing && <EmployeeEditDialog employee={editing} open onOpenChange={(o) => !o && setEditing(null)} />}
      {toggling && <StatusToggleDialog employee={toggling} open onOpenChange={(o) => !o && setToggling(null)} />}
    </div>
  );
}
