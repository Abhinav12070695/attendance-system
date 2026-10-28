import type { ReactNode, ThHTMLAttributes, TdHTMLAttributes } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "./button";

/** Wide screens: a table. Each page also renders a card list below md for phones. */
export function Table({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    // `relative`: absolutely positioned descendants (e.g. screen-reader-only header text) are
    // otherwise positioned against the page and escape the scroll box, widening the page.
    <div className={cn("relative overflow-x-auto", className)}>
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left text-sm" aria-label={label}>
        {children}
      </table>
    </div>
  );
}

export function Th({ className, children, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope="col"
      className={cn(
        "whitespace-nowrap border-b border-white/10 bg-white/[0.03] px-4 py-2.5 text-xs font-semibold text-subtle first:pl-5 last:pr-5 [&:not(:last-child)]:border-r [&:not(:last-child)]:border-r-white/[0.06]",
        className,
      )}
      {...props}
    >
      {children}
    </th>
  );
}

export function SortTh<T extends string>({
  label,
  field,
  sort,
  order,
  onSort,
  className,
}: {
  label: string;
  field: T;
  sort: T;
  order: "asc" | "desc";
  onSort: (field: T) => void;
  className?: string;
}) {
  const active = sort === field;
  const Icon = !active ? ArrowUpDown : order === "asc" ? ArrowUp : ArrowDown;
  return (
    <Th className={className} aria-sort={active ? (order === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={cn("-mx-1 inline-flex items-center gap-1.5 rounded px-1 hover:text-ink", active && "text-ink")}
      >
        {label}
        <Icon className={cn("size-3.5", !active && "opacity-50")} aria-hidden />
      </button>
    </Th>
  );
}

export function Tr({ children, className, onClick }: { children: ReactNode; className?: string; onClick?: () => void }) {
  return (
    <tr
      onClick={onClick}
      className={cn(
        "group transition-colors hover:bg-white/[0.045] focus-within:bg-white/[0.045] [&:last-child>td]:border-b-0",
        onClick && "cursor-pointer",
        className,
      )}
    >
      {children}
    </tr>
  );
}

export function Td({ className, children, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      className={cn(
        "border-b border-white/[0.07] px-4 py-3 align-middle first:pl-5 last:pr-5 [&:not(:last-child)]:border-r [&:not(:last-child)]:border-r-white/[0.04]",
        className,
      )}
      {...props}
    >
      {children}
    </td>
  );
}

export function MobileList({ children, label }: { children: ReactNode; label: string }) {
  return (
    <ul className="divide-y divide-white/[0.07] md:hidden" aria-label={label}>
      {children}
    </ul>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  noun = "records",
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  noun?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-5 py-3">
      <p className="text-[13px] text-muted" aria-live="polite">
        {total === 0 ? `No ${noun}` : `${from}–${to} of ${total} ${noun}`}
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => onPage(page - 1)} disabled={page <= 1} icon={<ChevronLeft aria-hidden />} aria-label="Previous page">
          <span className="hidden xs:inline">Previous</span>
        </Button>
        <span className="text-[13px] text-subtle">
          {page} / {pages}
        </span>
        <Button size="sm" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page">
          <span className="hidden xs:inline">Next</span>
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
