import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { logAudit } from "@/server/services/audit-service";
import { DEMO_ACCOUNTS, isDemoAccessOpen, isDemoAccount } from "./demo-access";
import type { UserRole } from "./rbac";

export interface DemoSignIn {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

/** The demo accounts that can be picked on the login page now. Never holds a real account. */
export async function listDemoSignIns(): Promise<DemoSignIn[]> {
  if (!isDemoAccessOpen()) return [];
  const emails = DEMO_ACCOUNTS.map((d) => d.email);
  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(users)
    .where(and(inArray(users.email, emails), eq(users.status, "active")));
  return rows
    .filter(isDemoAccount)
    .sort((a, b) => emails.indexOf(a.email) - emails.indexOf(b.email));
}

/** Checks and logs a demo sign-in. Returns null when that account cannot be used. */
export async function signInAsDemo(email: string): Promise<DemoSignIn | null> {
  const account = (await listDemoSignIns()).find((d) => d.email === email);
  if (!account) {
    await logAudit({
      userEmail: email,
      action: "auth.login_failed",
      entityType: "user",
      afterJson: { reason: "demo_sign_in_unavailable" },
    });
    return null;
  }
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, account.id));
  await logAudit({
    userId: account.id,
    userEmail: account.email,
    userRole: account.role,
    action: "auth.login",
    entityType: "user",
    entityId: account.id,
    afterJson: { demoSignIn: true },
  });
  return account;
}
