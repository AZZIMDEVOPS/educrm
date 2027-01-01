import { getAppEnv } from "@/server/adapters/email-adapter";
import type { UserRole } from "./rbac";

/**
 * Shared sign-ins for people testing the staging site. They are picked on the login page and
 * need no password or two-factor, so they work only when APP_ENV is exactly "staging" and
 * DEMO_SIGN_INS is "on". Otherwise they cannot sign in and their open sessions end.
 */
export const DEMO_ACCOUNTS: ReadonlyArray<{
  email: string;
  name: string;
  role: UserRole;
  /** Shown under the name on the login page. */
  about: string;
}> = [
  {
    email: "demo.admin@mecone.test",
    name: "SUPER ADMIN - ICT Officer",
    role: "super_admin",
    about: "Full system access, settings, and user management",
  },
  {
    email: "demo.head@mecone.test",
    name: "ADMIN",
    role: "head_of_admissions",
    about: "All families, approvals, pipeline, and reports",
  },
  {
    email: "demo.leadership@mecone.test",
    name: "COO",
    role: "leadership",
    about: "Executive dashboard totals and aggregate exports",
  },
  {
    email: "demo.marketing@mecone.test",
    name: "COMMUNICATIONS/ICT OFFICER",
    role: "marketing",
    about: "Sources, QR codes, website & social feeds",
  },
  {
    email: "demo.officer@mecone.test",
    name: "ADMISSIONS LIAISON OFFICER",
    role: "admissions_officer",
    about: "Assigned families, calls, emails, and visits",
  },
];

/** Email and role must both match, so a demo address given another role needs two-factor again. */
export function isDemoAccount(user: { email: string; role: string }): boolean {
  return DEMO_ACCOUNTS.some((d) => d.email === user.email && d.role === user.role);
}

export function isDemoAccessOpen(): boolean {
  return getAppEnv() === "staging" && (process.env.DEMO_SIGN_INS ?? "").trim() === "on";
}

export function skipsTwoFactor(user: { email: string; role: string }): boolean {
  return isDemoAccount(user) && isDemoAccessOpen();
}
