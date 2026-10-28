import { passwordStrength } from "../lib/validation";
import { cn } from "../lib/utils";

/** Strength guidance under new-password fields. */
export function PasswordMeter({ value }: { value: string }) {
  const { score, label } = passwordStrength(value);
  if (!value) return <span>At least 10 characters.</span>;
  const colors = ["bg-white/15", "bg-danger", "bg-warning", "bg-success"];
  return (
    <span className="flex items-center gap-2">
      <span className="flex gap-1" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={cn("h-1 w-7 rounded-full", i <= score ? colors[score] : "bg-white/15")} />
        ))}
      </span>
      <span>{label}</span>
    </span>
  );
}
