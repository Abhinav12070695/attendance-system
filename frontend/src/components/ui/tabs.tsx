import type { ReactNode } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "../../lib/utils";

export const Tabs = TabsPrimitive.Root;
export const TabsContent = TabsPrimitive.Content;

export function TabsList({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  return (
    <TabsPrimitive.List aria-label={label} className={cn("glass inline-flex max-w-full gap-1 overflow-x-auto rounded-control p-1", className)}>
      {children}
    </TabsPrimitive.List>
  );
}

export function TabsTrigger({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsPrimitive.Trigger
      value={value}
      className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 text-[13px] font-semibold text-muted transition-colors hover:text-ink data-[state=active]:bg-white/[0.12] data-[state=active]:text-ink data-[state=active]:shadow-[inset_0_1px_0_rgb(255_255_255/0.1)] coarse:h-10 [&_svg]:size-4"
    >
      {children}
    </TabsPrimitive.Trigger>
  );
}
