import "./load-env";
import { count, eq, inArray } from "drizzle-orm";
import { db, pool } from "./index";
import { auditLogs, families, sessions, users } from "./schema";
import { getAppEnv } from "../server/adapters/email-adapter";
import { DEMO_ACCOUNTS, isDemoAccessOpen } from "../server/auth/demo-access";

/**
 * Creates or closes the shared demo sign-ins (see src/server/auth/demo-access.ts).
 *
 *   npm run db:demo-accounts               create them, or put them back as they were. Asks for nothing
 *   npm run db:demo-accounts -- --remove   deactivate them and end their sessions now
 */
const emails = DEMO_ACCOUNTS.map((d) => d.email);

async function logForUser(user: typeof users.$inferSelect, action: string) {
  await db.insert(auditLogs).values({
    userEmail: "command line",
    action,
    entityType: "user",
    entityId: user.id,
    afterJson: { email: user.email, role: user.role },
  });
}

async function createAccounts() {
  if (getAppEnv() !== "staging") {
    throw new Error("Demo sign-ins can only be created when APP_ENV is staging.");
  }

  const fresh = {
    passwordHash: null,
    status: "active" as const,
    totpEnabled: false,
    totpSecretEnc: null,
    failedLoginCount: 0,
    lockedUntil: null,
    updatedAt: new Date(),
  };
  for (const { email, name, role } of DEMO_ACCOUNTS) {
    const values = {
      email,
      name,
      role,
      ...fresh,
      sectionSlugs: ["pre-school", "primary", "junior", "senior"],
    };
    const [user] = await db
      .insert(users)
      .values(values)
      .onConflictDoUpdate({ target: users.email, set: values })
      .returning();
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await logForUser(user, "user.demo_account_ready");
    console.log(`Ready: ${user.email} (${user.name})`);
  }
  console.log(
    isDemoAccessOpen()
      ? "They can be picked on the login page now."
      : "They stay closed until DEMO_SIGN_INS=on is set and the app container is recreated."
  );
}

async function removeAccounts() {
  const closed = await db
    .update(users)
    .set({ status: "deactivated", passwordHash: null, updatedAt: new Date() })
    .where(inArray(users.email, emails))
    .returning();
  for (const user of closed) {
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await logForUser(user, "user.demo_account_removed");
    const [owned] = await db
      .select({ n: count() })
      .from(families)
      .where(eq(families.ownerId, user.id));
    console.log(
      `Closed: ${user.email}${owned.n ? `. Still owns ${owned.n} families: reassign them in Settings, Users and roles.` : ""}`
    );
  }
  if (closed.length === 0) console.log("There are no demo sign-ins to close.");
}

(process.argv.includes("--remove") ? removeAccounts() : createAccounts())
  .catch((err) => {
    console.error("Demo accounts:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
