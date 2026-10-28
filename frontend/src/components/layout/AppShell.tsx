import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  BarChart3,
  ChevronRight,
  ClipboardList,
  History,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ScanFace,
  Settings2,
  UserCog,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { cn } from "../../lib/utils";
import { clockParts } from "../../lib/format";
import { useNow } from "../../lib/hooks";
import { Avatar } from "../ui/misc";
import { DropdownContent, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from "../ui/menu";
import { Button } from "../ui/button";
import { BrandMark } from "./Brand";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  short?: string;
}

export const ADMIN_NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/employees", label: "Employees", icon: Users },
  { to: "/attendance", label: "Attendance records", icon: ClipboardList, end: true },
  { to: "/attendance/station", label: "Punch station", icon: ScanFace },
  { to: "/reports", label: "Reports", icon: BarChart3 },
  { to: "/users", label: "User accounts", icon: UserCog },
  { to: "/settings", label: "Settings", icon: Settings2 },
];

export const EMPLOYEE_NAV: NavItem[] = [
  { to: "/", label: "My dashboard", short: "Home", icon: Home, end: true },
  { to: "/attendance/mark", label: "Mark attendance", short: "Punch", icon: ScanFace },
  { to: "/attendance/history", label: "My history", short: "History", icon: History },
  { to: "/profile", label: "Profile", icon: UserRound },
];

/** Page titles and breadcrumb parents, by path. */
const PAGES: { match: RegExp; title: string; parent?: { label: string; to: string } }[] = [
  { match: /^\/employees\/new$/, title: "Register employee", parent: { label: "Employees", to: "/employees" } },
  { match: /^\/employees\/[^/]+$/, title: "Employee details", parent: { label: "Employees", to: "/employees" } },
  { match: /^\/employees$/, title: "Employees" },
  { match: /^\/attendance\/station$/, title: "Punch station" },
  { match: /^\/attendance\/mark$/, title: "Mark attendance" },
  { match: /^\/attendance\/history$/, title: "My history" },
  { match: /^\/attendance$/, title: "Attendance records" },
  { match: /^\/reports$/, title: "Reports" },
  { match: /^\/users$/, title: "User accounts" },
  { match: /^\/settings$/, title: "Settings" },
  { match: /^\/profile$/, title: "Profile" },
];

const COLLAPSE_KEY = "fa.sidebar.collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function NavLinks({ items, collapsed, onNavigate }: { items: NavItem[]; collapsed?: boolean; onNavigate?: () => void }) {
  return (
    <ul className="space-y-1">
      {items.map((item) => (
        <li key={item.to}>
          <NavLink
            to={item.to}
            end={item.end}
            onClick={onNavigate}
            title={collapsed ? item.label : undefined}
            aria-label={collapsed ? item.label : undefined}
            className={({ isActive }) =>
              cn(
                "group relative flex h-10 items-center gap-3 rounded-control px-3 text-[13.5px] font-semibold transition-colors coarse:h-11",
                collapsed && "justify-center px-0",
                isActive
                  ? "bg-gradient-to-r from-accent/20 to-accent-violet/10 text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]"
                  : "text-muted hover:bg-white/[0.06] hover:text-ink",
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span aria-hidden className="absolute -left-3 top-2 h-6 w-[3px] rounded-r-full bg-gradient-to-b from-accent to-accent-violet" />
                )}
                <item.icon className={cn("size-[18px] shrink-0", isActive ? "text-accent-ink" : "text-subtle group-hover:text-muted")} aria-hidden />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </>
            )}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function AccountMenu({ compact }: { compact?: boolean }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  const photo = user.employee ? `/employees/${user.employee.id}/photo` : null;
  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <button
          type="button"
          className="flex min-w-0 items-center gap-2.5 rounded-full py-1 pl-1 pr-1 text-left transition-colors hover:bg-white/[0.07] sm:pr-3"
          aria-label={`Account menu for ${user.full_name}`}
        >
          <Avatar name={user.full_name} photoPath={photo} size="sm" />
          {!compact && (
            <span className="hidden min-w-0 sm:block">
              <span className="block max-w-[160px] truncate text-[13px] font-semibold text-ink">{user.full_name}</span>
              <span className="block text-2xs text-subtle">{user.role === "admin" ? "Administrator" : "Employee"}</span>
            </span>
          )}
        </button>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>
          <span className="block truncate text-sm font-semibold text-ink">{user.full_name}</span>
          <span className="block truncate text-xs text-subtle">
            {user.username}
            {user.employee ? `, ${user.employee.emp_code}` : ""}
          </span>
        </DropdownLabel>
        <DropdownSeparator />
        <DropdownItem icon={<UserRound aria-hidden />} onSelect={() => navigate("/profile")}>
          Profile and password
        </DropdownItem>
        <DropdownItem icon={<LogOut aria-hidden />} onSelect={() => void logout()} tone="danger">
          Sign out
        </DropdownItem>
      </DropdownContent>
    </DropdownMenu>
  );
}

function TopClock() {
  const now = useNow(1000);
  const { time, period, date } = clockParts(now);
  return (
    <div className="hidden text-right md:block" aria-hidden>
      <p className="text-[13px] font-semibold leading-tight text-ink">
        {time} <span className="text-2xs font-semibold text-subtle">{period}</span>
      </p>
      <p className="text-2xs leading-tight text-subtle">{date}</p>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { isAdmin, user, logout } = useAuth();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const nav = isAdmin ? ADMIN_NAV : EMPLOYEE_NAV;
  const page = PAGES.find((p) => p.match.test(location.pathname));
  const title = page?.title ?? (isAdmin ? "Dashboard" : "My dashboard");

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, [collapsed]);

  useEffect(() => {
    document.title = `${title} | Field Attendance`;
  }, [title]);

  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside
        className={cn(
          "glass fixed inset-y-3 left-3 z-30 hidden flex-col rounded-panel transition-[width] duration-200 lg:flex",
          collapsed ? "w-[76px]" : "w-[248px]",
        )}
        aria-label="Sidebar"
      >
        <div className={cn("flex h-16 items-center gap-3 px-5", collapsed && "justify-center px-0")}>
          <BrandMark />
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-[15px] font-bold tracking-tight text-ink">Field Attendance</p>
              <p className="text-2xs text-subtle">{isAdmin ? "Administration" : "Employee"}</p>
            </div>
          )}
        </div>
        <nav aria-label="Main" className={cn("flex-1 overflow-y-auto px-3 pt-2", collapsed && "px-2")}>
          <NavLinks items={nav} collapsed={collapsed} />
        </nav>
        <div className={cn("border-t border-white/10 p-3", collapsed && "px-2")}>
          <Button
            variant="ghost"
            size="sm"
            className={cn("w-full justify-start", collapsed && "justify-center px-0")}
            onClick={() => setCollapsed((c) => !c)}
            icon={collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
          >
            {!collapsed && "Collapse"}
          </Button>
        </div>
      </aside>

      <div className={cn("transition-[padding] duration-200", collapsed ? "lg:pl-[92px]" : "lg:pl-[264px]")}>
        {/* Floating top bar */}
        <header className="sticky top-0 z-20 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] lg:pr-3">
          <div className="glass flex h-14 items-center gap-2 rounded-panel pl-2 pr-2 sm:pl-3 coarse:h-16">
            {isAdmin && (
              <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
                <Menu aria-hidden />
              </Button>
            )}
            {!isAdmin && (
              <span className="pl-1 lg:hidden">
                <BrandMark small />
              </span>
            )}
            <div className="min-w-0 flex-1 px-1">
              {page?.parent ? (
                <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-[13px]">
                  <Link to={page.parent.to} className="shrink-0 text-subtle hover:text-ink">
                    {page.parent.label}
                  </Link>
                  <ChevronRight className="size-3.5 shrink-0 text-subtle" aria-hidden />
                  <span className="truncate font-semibold text-ink" aria-current="page">
                    {page.title}
                  </span>
                </nav>
              ) : (
                <p className="truncate text-[15px] font-semibold tracking-tight text-ink">{title}</p>
              )}
            </div>
            <TopClock />
            <span className="mx-1 hidden h-8 w-px bg-white/10 md:block" aria-hidden />
            <AccountMenu />
          </div>
        </header>

        <main
          className={cn(
            "mx-auto w-full max-w-[1440px] px-3 pb-10 pt-5 sm:px-4 lg:px-6",
            !isAdmin && "max-lg:pb-[calc(96px+env(safe-area-inset-bottom))]",
          )}
        >
          {children}
        </main>
      </div>

      {/* Admin: navigation drawer below the desktop breakpoint */}
      {isAdmin && (
        <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-[#030611]/70 backdrop-blur-[4px] data-[state=open]:animate-fade-in lg:hidden" />
            <DialogPrimitive.Content
              aria-label="Navigation menu"
              className="glass-strong fixed inset-y-0 left-0 z-50 flex w-[min(300px,86vw)] flex-col rounded-r-panel pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] focus:outline-none data-[state=open]:animate-slide-in-left lg:hidden"
            >
              <DialogPrimitive.Title className="sr-only">Navigation menu</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">Pages of the attendance system</DialogPrimitive.Description>
              <div className="flex h-16 items-center justify-between gap-3 px-5 short:h-12">
                <div className="flex items-center gap-3">
                  <BrandMark />
                  <p className="text-[15px] font-bold tracking-tight">Field Attendance</p>
                </div>
                <DialogPrimitive.Close asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Close menu">
                    <X aria-hidden />
                  </Button>
                </DialogPrimitive.Close>
              </div>
              <aside className="flex-1 overflow-y-auto px-3 pt-2">
                <nav aria-label="Main">
                  <NavLinks items={nav} onNavigate={() => setDrawerOpen(false)} />
                </nav>
              </aside>
              <div className="border-t border-white/10 p-3 short:p-2">
                <div className="mb-2 flex items-center gap-3 px-2 short:hidden">
                  <Avatar name={user?.full_name ?? ""} size="sm" />
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold">{user?.full_name}</p>
                    <p className="truncate text-2xs text-subtle">{user?.username}</p>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="w-full justify-start text-danger hover:text-danger" icon={<LogOut aria-hidden />} onClick={() => void logout()}>
                  Sign out
                </Button>
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      )}

      {/* Employee: bottom navigation on phones and tablets, within thumb reach */}
      {!isAdmin && (
        <nav
          aria-label="Main"
          className="glass fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 rounded-panel px-1.5 py-1.5 lg:hidden"
        >
          <ul className="grid grid-cols-4 gap-1">
            {EMPLOYEE_NAV.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    cn(
                      "flex h-14 flex-col items-center justify-center gap-1 rounded-tile text-2xs font-semibold transition-colors",
                      isActive ? "bg-gradient-to-b from-accent/25 to-accent-violet/15 text-ink" : "text-muted hover:text-ink",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <item.icon className={cn("size-5", isActive ? "text-accent-ink" : "text-subtle")} aria-hidden />
                      {item.short ?? item.label}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
