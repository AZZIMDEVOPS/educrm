import { z } from "zod";

/**
 * Shared MEC CRM Enterprise Input Validation & Sanitisation Library
 * Used on BOTH client forms (real-time inline feedback) and server API routes (primary boundary).
 */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Detects obvious active XSS / script-injection patterns while allowing legitimate
 * names, punctuation, Swahili/English apostrophes, accents (Crèche), and school text.
 */
const DANGEROUS_INPUT_PATTERNS: ReadonlyArray<RegExp> = [
  /<\s*script\b/i,
  /<\s*\/\s*script\s*>/i,
  /<\s*(iframe|object|embed|svg|math|form|meta|link|base)\b[^>]*>/i,
  /\bjavascript\s*:/i,
  /\bvbscript\s*:/i,
  /\bdata\s*:\s*text\/html/i,
  /\bon(?:error|load|click|mouseover|focus|blur|submit|input|animationstart)\s*=/i,
];

export function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS_RE, "").trim();
}

export function containsDangerousMarkup(value: string): boolean {
  return DANGEROUS_INPUT_PATTERNS.some((rx) => rx.test(value));
}

/**
 * Neutralises Excel / CSV Formula Injection (CWE-1236) in exported spreadsheets/CSVs.
 */
export function safeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const clean = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const guarded = /^[=+\-@\t]/.test(clean) ? `'${clean}` : clean;
  return `"${guarded.replace(/"/g, '""')}"`;
}

export function safeTextSchema(label: string, min: number, max: number) {
  return z
    .string()
    .transform((v) => stripControlChars(v))
    .refine((v) => v.length >= min, {
      message: min === 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`,
    })
    .refine((v) => v.length <= max, {
      message: `${label} must be ${max} characters or fewer.`,
    })
    .refine((v) => !containsDangerousMarkup(v), {
      message: `${label} contains disallowed script or HTML markup.`,
    });
}

export function optionalSafeTextSchema(label: string, max: number) {
  return z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v == null ? "" : stripControlChars(v)))
    .refine((v) => v.length <= max, {
      message: `${label} must be ${max} characters or fewer.`,
    })
    .refine((v) => !v || !containsDangerousMarkup(v), {
      message: `${label} contains disallowed script or HTML markup.`,
    });
}

export const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const strictEmailSchema = z
  .string()
  .transform((v) => stripControlChars(v).toLowerCase())
  .refine((v) => v.length <= 180 && STRICT_EMAIL_RE.test(v), {
    message: "Enter a valid email address (for example name@example.com).",
  });

export const optionalEmailSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v == null ? "" : stripControlChars(v).toLowerCase()))
  .refine((v) => !v || (v.length <= 180 && STRICT_EMAIL_RE.test(v)), {
    message: "Enter a valid email address (for example name@example.com).",
  });

/**
 * Validates Kenyan numbers (07xx, 01xx, +254...) and standard international E.164 numbers (7-15 digits).
 */
export function isValidPhoneInput(raw: string): boolean {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  if (!cleaned) return false;
  if (/^(07|01)\d{8}$/.test(cleaned)) return true;
  if (/^254(7|1)\d{8}$/.test(cleaned)) return true;
  if (/^\+254(7|1)\d{8}$/.test(cleaned)) return true;
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return true;
  if (/^\d{9,15}$/.test(cleaned)) return true;
  return false;
}

export const strictPhoneSchema = z
  .string()
  .transform((v) => stripControlChars(v))
  .refine((v) => v.length <= 32 && isValidPhoneInput(v), {
    message: "Enter a valid phone number (for example 0712 345 678 or +254 712 345 678).",
  });

export const optionalPhoneSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v == null ? "" : stripControlChars(v)))
  .refine((v) => !v || (v.length <= 32 && isValidPhoneInput(v)), {
    message: "Enter a valid phone number (for example 0712 345 678 or +254 712 345 678).",
  });

/**
 * Strict calendar YYYY-MM-DD validator (rejects impossible dates like 2027-02-31).
 */
export function isValidIsoDate(raw: string): boolean {
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export const isoDateSchema = z
  .string()
  .transform((v) => stripControlChars(v))
  .refine((v) => isValidIsoDate(v), {
    message: "Enter a valid date in YYYY-MM-DD format.",
  });

/**
 * Validates HTTP(S) URLs and rejects javascript:/data:/file: and local/private hostnames.
 */
export function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export const optionalSafeUrlSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v == null ? "" : stripControlChars(v)))
  .refine((v) => !v || (v.length <= 600 && isSafeHttpUrl(v)), {
    message: "Enter a valid public https:// or http:// URL.",
  });

export const monetaryKesSchema = z.coerce
  .number({ invalid_type_error: "Enter a valid KES amount." })
  .refine((n) => Number.isFinite(n), { message: "Enter a valid numeric amount." })
  .refine((n) => n >= 0, { message: "Amount cannot be negative." })
  .refine((n) => n <= 1_000_000_000, { message: "Amount exceeds the maximum permitted limit (KES 1,000,000,000)." });

export const idOrTscSchema = z
  .string()
  .optional()
  .nullable()
  .transform((v) => (v == null ? "" : stripControlChars(v)))
  .refine((v) => !v || (v.length <= 40 && /^[A-Za-z0-9/\-.\s]+$/.test(v)), {
    message: "Identification / TSC / NEMIS number may contain letters, numbers, dashes, or slashes only.",
  });

// --- Client-side real-time inline validation helpers ---

export function validateNameField(value: string, label = "Full name", required = true): string | null {
  const v = stripControlChars(value);
  if (!v) return required ? `${label} is required.` : null;
  if (v.length < 2) return `${label} must be at least 2 characters.`;
  if (v.length > 160) return `${label} must be 160 characters or fewer.`;
  if (containsDangerousMarkup(v)) return `${label} contains disallowed characters.`;
  return null;
}

export function validateEmailField(value: string, required = false): string | null {
  const v = stripControlChars(value);
  if (!v) return required ? "Email address is required." : null;
  if (v.length > 180 || !STRICT_EMAIL_RE.test(v)) {
    return "Enter a valid email address (for example parent@example.com).";
  }
  return null;
}

export function validatePhoneField(value: string, required = false): string | null {
  const v = stripControlChars(value);
  if (!v) return required ? "Phone number is required." : null;
  if (!isValidPhoneInput(v)) {
    return "Enter a valid Kenyan or international phone number (for example 0712 345 678).";
  }
  return null;
}

export function validateMoneyField(value: string, label = "Amount", required = true): string | null {
  const v = value.trim();
  if (!v) return required ? `${label} is required.` : null;
  const n = Number(v);
  if (!Number.isFinite(n)) return `${label} must be a valid number.`;
  if (n < 0) return `${label} cannot be negative.`;
  if (n > 1_000_000_000) return `${label} exceeds the maximum limit.`;
  return null;
}

export function validateUrlField(value: string, required = false): string | null {
  const v = stripControlChars(value);
  if (!v) return required ? "URL is required." : null;
  if (!isSafeHttpUrl(v)) return "Enter a valid public https:// URL.";
  return null;
}

export interface PasswordRuleStatus {
  minLength: boolean;
  hasLower: boolean;
  hasUpper: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
  valid: boolean;
  message: string | null;
}

export function evaluatePasswordStrength(password: string): PasswordRuleStatus {
  const minLength = password.length >= 10 && password.length <= 128;
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const valid = minLength && hasLower && hasUpper && hasNumber && hasSymbol;

  let message: string | null = null;
  if (password.length > 0 && !valid) {
    if (!minLength) message = "Use 10–128 characters.";
    else if (!hasUpper) message = "Add at least one uppercase letter (A–Z).";
    else if (!hasLower) message = "Add at least one lowercase letter (a–z).";
    else if (!hasNumber) message = "Add at least one number (0–9).";
    else if (!hasSymbol) message = "Add at least one special character (e.g. ! @ # $ %).";
  }
  return { minLength, hasLower, hasUpper, hasNumber, hasSymbol, valid, message };
}
