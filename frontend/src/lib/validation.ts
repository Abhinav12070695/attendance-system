/**
 * Form validation rules. They mirror the backend's rules (backend/app/schemas.py) so people
 * see problems before submitting; the backend still validates everything.
 */
import { z } from "zod";

export const nameField = z
  .string()
  .transform((v) => v.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(2, "Enter at least 2 characters.").max(120, "Use 120 characters or fewer."));

export const usernameField = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, "3–32 characters: lowercase letters, digits, '.', '_' or '-'."),
  );

export const passwordField = z
  .string()
  .min(10, "Use at least 10 characters.")
  .refine((v) => new TextEncoder().encode(v).length <= 72, "Use 72 bytes or fewer.");

export const emailField = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.union([z.literal(""), z.string().email("Enter a valid email address.").max(254)]));

export const empCodeField = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,19}$/, "2–20 letters, digits, '-' or '_', e.g. FW-0042."));

/** Optional Aadhaar: 12 digits, not starting with 0 or 1. Spaces and hyphens are allowed. */
export const aadhaarField = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .pipe(z.union([z.literal(""), z.string().regex(/^[2-9]\d{11}$/, "12 digits; cannot start with 0 or 1.")]));

export function passwordsMatch<T extends { password: string; confirm: string }>(schema: z.ZodType<T>) {
  return schema.refine((v) => v.password === v.confirm, { message: "The passwords do not match.", path: ["confirm"] });
}

/** Strength hint for new passwords (guidance only; the rule is length ≥ 10). */
export function passwordStrength(value: string): { score: 0 | 1 | 2 | 3; label: string } {
  if (!value) return { score: 0, label: "" };
  let variety = 0;
  if (/[a-z]/.test(value)) variety++;
  if (/[A-Z]/.test(value)) variety++;
  if (/\d/.test(value)) variety++;
  if (/[^A-Za-z0-9]/.test(value)) variety++;
  if (value.length < 10) return { score: 1, label: "Too short" };
  if (value.length >= 14 && variety >= 3) return { score: 3, label: "Strong" };
  if (variety >= 2) return { score: 2, label: "Good" };
  return { score: 1, label: "Weak: mix letters, numbers and symbols" };
}
