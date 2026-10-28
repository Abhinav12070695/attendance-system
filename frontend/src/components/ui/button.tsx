import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-control font-semibold transition-[background-color,border-color,box-shadow,color,opacity] duration-150 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-gradient-to-r from-accent-strong to-[#7a55f0] text-white shadow-[0_6px_20px_-6px_rgb(var(--accent)/0.6),inset_0_1px_0_rgb(255_255_255/0.18)] hover:from-[#5574f0] hover:to-[#8562f5]",
        secondary: "glass text-ink hover:bg-white/10 hover:border-white/20",
        ghost: "text-muted hover:bg-white/[0.07] hover:text-ink",
        danger: "bg-danger/15 text-danger ring-1 ring-inset ring-danger/35 hover:bg-danger/25",
        success: "bg-success/15 text-success ring-1 ring-inset ring-success/35 hover:bg-success/25",
      },
      size: {
        sm: "h-8 px-3 text-[13px] coarse:h-10",
        md: "h-10 px-4 text-sm coarse:h-11",
        lg: "h-12 px-6 text-[15px]",
        icon: "size-10 coarse:size-11",
        "icon-sm": "size-8 coarse:size-10",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, icon, children, disabled, type, ...props },
  ref,
) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      type={asChild ? undefined : (type ?? "button")}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading ? <Loader2 className="animate-spin" aria-hidden /> : icon}
          {children}
        </>
      )}
    </Component>
  );
});
