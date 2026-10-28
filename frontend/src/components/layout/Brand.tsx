import { cn } from "../../lib/utils";

/** Clock-face mark: a gradient ring with hands, matching the favicon. */
export function BrandMark({ small }: { small?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[11px] bg-[#0c1428] ring-1 ring-inset ring-white/15 shadow-[0_6px_18px_-6px_rgb(var(--accent)/0.7)]",
        small ? "size-8" : "size-9",
      )}
      aria-hidden
    >
      <svg viewBox="0 0 32 32" className={small ? "size-6" : "size-7"}>
        <defs>
          <linearGradient id="brand-ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#638cff" />
            <stop offset="1" stopColor="#9270ff" />
          </linearGradient>
        </defs>
        <circle cx="16" cy="16" r="10" fill="none" stroke="url(#brand-ring)" strokeWidth="2.8" />
        <path d="M16 10.2V16l3.8 2.5" fill="none" stroke="#f4f7ff" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/** Ambient light behind the glass: two soft radial glows on deep navy. Fixed, not animated. */
export function Ambient() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-canvas">
      <div className="absolute -left-[20%] -top-[25%] h-[70vh] w-[70vw] rounded-full bg-[radial-gradient(closest-side,rgb(99_140_255/0.22),transparent)]" />
      <div className="absolute -bottom-[30%] -right-[15%] h-[75vh] w-[65vw] rounded-full bg-[radial-gradient(closest-side,rgb(146_112_255/0.18),transparent)]" />
      <div className="absolute left-[35%] top-[40%] h-[40vh] w-[40vw] rounded-full bg-[radial-gradient(closest-side,rgb(54_211_153/0.05),transparent)]" />
    </div>
  );
}
