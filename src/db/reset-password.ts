import "./load-env";
import { eq } from "drizzle-orm";
import { db, pool } from "./index";
import { readHidden } from "./read-hidden";
import { auditLogs, sessions, users } from "./schema";
import { hashPassword, validatePasswordPolicy } from "../server/auth/password";

function getArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim();
  }
  return null;
}

/**
 * Silent interactive password reset CLI for staging & production.
 * Updates password_hash, clears lockout counters, ends ALL active sessions, and logs an audit entry.
 *
 * Usage:
 *   npm run db:reset-password -- --email admin@mecone-staging.local
 */
async function resetPassword() {
  const emailArg = getArg("--email") ?? process.env.RESET_EMAIL?.trim() ?? "";
  if (!emailArg) {
    throw new Error("Pass --email <user-email>, e.g. npm run db:reset-password -- --email admin@mecone-staging.local");
  }
  const email = emailArg.toLowerCase();

  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!user) {
    throw new Error(`No user found with email ${email}.`);
  }

  const newPassword = await readHidden(`New password for ${user.email} (min 10 chars, hidden): `);
  const confirmPassword = await readHidden("Confirm new password (hidden): ");

  if (newPassword !== confirmPassword) {
    throw new Error("Passwords did not match.");
  }

  const policyErr = validatePasswordPolicy(newPassword);
  if (policyErr) {
    throw new Error(policyErr);
  }

  const passwordHash = await hashPassword(newPassword);
  await db
    .update(users)
    .set({
      passwordHash,
      failedLoginCount: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  const deletedSessions = await db
    .delete(sessions)
    .where(eq(sessions.userId, user.id))
    .returning({ id: sessions.id });

  await db.insert(auditLogs).values({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "auth.password_reset_cli",
    entityType: "user",
    entityId: user.id,
    afterJson: { sessionsRevoked: deletedSessions.length },
  });

  console.log(
    `Password updated for ${user.email}. Ended ${deletedSessions.length} active session(s).`
  );
}

resetPassword()
  .catch((err) => {
    console.error("Password reset failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
