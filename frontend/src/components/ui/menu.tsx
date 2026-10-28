import type { ReactNode } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { cn } from "../../lib/utils";

export const DropdownMenu = Menu.Root;
export const DropdownTrigger = Menu.Trigger;

export function DropdownContent({ children, align = "end", className }: { children: ReactNode; align?: "start" | "end"; className?: string }) {
  return (
    <Menu.Portal>
      <Menu.Content
        align={align}
        sideOffset={8}
        collisionPadding={12}
        className={cn("glass-strong z-50 min-w-[220px] rounded-tile p-1.5 data-[state=open]:animate-menu-in", className)}
      >
        {children}
      </Menu.Content>
    </Menu.Portal>
  );
}

export function DropdownItem({
  children,
  onSelect,
  icon,
  tone,
}: {
  children: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  tone?: "danger";
}) {
  return (
    <Menu.Item
      onSelect={onSelect}
      className={cn(
        "flex h-9 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none coarse:h-11 [&_svg]:size-4",
        tone === "danger" ? "text-danger data-[highlighted]:bg-danger/12" : "text-ink data-[highlighted]:bg-white/[0.08]",
      )}
    >
      {icon}
      {children}
    </Menu.Item>
  );
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return <Menu.Label className="px-2.5 pb-2 pt-1.5">{children}</Menu.Label>;
}

export function DropdownSeparator() {
  return <Menu.Separator className="my-1 h-px bg-white/10" />;
}
