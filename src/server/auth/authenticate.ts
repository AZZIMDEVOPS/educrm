import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, inAppAlerts, users } from "@/db/schema";
import { verifyPassword } from "./password";
import {
  UserRole,
  getDefaultLandingPath,
  requiresMandatoryTwoFactor,
} from "./rbac";
import { isDemoAccount } from "./demo-access";
import { getRequestMeta, logAudit } from "@/server/services/audit-service";

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MINUTES = 15;

export type AuthResult =
  | {
      ok: true;
      user: {
        id: string;
        email: string;
        role: UserRole;
        totpEnabled: boolean;
      };
      needs2faVerify: boolean;
      needs2faSetup: boolean;
      nextUrl: string;
    }
  | {
      ok: false;
      status: 401 | 423;
      error: string;
      locked?: boolean;
      failedAttempts?: number;
    };

/**
 * Verifies email + password against PostgreSQL, enforces 5-attempt lockout,
 * and logs all attempts to the append-only audit log.
 */
export async function authenticateCredentials(
  rawEmail: string,
  password: string,
  now = new Date()
): Promise<AuthResult> {
  const email = rawEmail.trim().toLowerCase();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  // Demo accounts are only opened from the picker on the login page, never with a password.
  if (!user || !user.passwordHash || user.status !== "active" || isDemoAccount(user)) {
    await logAudit({
      userEmail: email,
      action: "auth.login_failed",
      entityType: "user",
      afterJson: { reason: "unknown_or_inactive" },
    });
    return { ok: false, status: 401, error: "Incorrect email or password." };
  }

  if (user.lockedUntil && user.lockedUntil > now) {
    const minsLeft = Math.ceil(
      (user.lockedUntil.getTime() - now.getTime()) / 60_000
    );
    await logAudit({
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      action: "auth.login_locked",
      entityType: "user",
      entityId: user.id,
    });
    return {
      ok: false,
      status: 423,
      locked: true,
      error: `This account is locked after too many failed attempts. Try again in ${minsLeft} minute${minsLeft === 1 ? "" : "s"}.`,
    };
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    const nextCount = user.failedLoginCount + 1;
    const shouldLock = nextCount >= MAX_FAILED_LOGIN_ATTEMPTS;
    await db
      .update(users)
      .set({
        failedLoginCount: nextCount,
        lockedUntil: shouldLock
          ? new Date(now.getTime() + LOCKOUT_DURATION_MINUTES * 60_000)
          : null,
        updatedAt: now,
      })
      .where(eq(users.id, user.id));

    await logAudit({
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      action: "auth.login_failed",
      entityType: "user",
      entityId: user.id,
      afterJson: { failedAttempts: nextCount, locked: shouldLock },
    });

    return {
      ok: false,
      status: 401,
      locked: shouldLock,
      failedAttempts: nextCount,
      error: shouldLock
        ? `Account locked for ${LOCKOUT_DURATION_MINUTES} minutes after ${MAX_FAILED_LOGIN_ATTEMPTS} failed attempts.`
        : "Incorrect email or password.",
    };
  }

  const priorFailedCount = user.failedLoginCount;
  const reqMeta = await getRequestMeta();
  const [prevLogin] = await db
    .select({ ipAddress: auditLogs.ipAddress })
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, user.id), eq(auditLogs.action, "auth.login")))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);

  await db
    .update(users)
    .set({
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: now,
      updatedAt: now,
    })
    .where(eq(users.id, user.id));

  const role = user.role as UserRole;
  const needs2faVerify = Boolean(user.totpEnabled);
  const needs2faSetup = requiresMandatoryTwoFactor(role) && !user.totpEnabled;

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "auth.login",
    entityType: "user",
    entityId: user.id,
    afterJson: { needs2faVerify, needs2faSetup },
  });

  // Notify user on suspicious sign-in (new IP address or sign-in after prior failed attempts)
  const isNewIp =
    Boolean(prevLogin?.ipAddress && reqMeta.ipAddress) &&
    prevLogin!.ipAddress !== reqMeta.ipAddress &&
    reqMeta.ipAddress !== "127.0.0.1" &&
    reqMeta.ipAddress !== "::1";
  if (isNewIp || priorFailedCount >= 2) {
    const alertMsg = isNewIp
      ? `New sign-in detected from IP ${reqMeta.ipAddress}. If this wasn't you, change your password immediately.`
      : `Successful sign-in after ${priorFailedCount} failed password attempt${priorFailedCount === 1 ? "" : "s"}. Review your account security if unexpected.`;
    await db
      .insert(inAppAlerts)
      .values({
        recipientRole: role,
        recipientUserId: user.id,
        kind: "security_alert",
        message: alertMsg,
        dedupeKey: `sec_login_${user.id}_${now.getTime()}`,
      })
      .onConflictDoNothing();
  }

  const nextUrl = needs2faVerify
    ? "/2fa-verify"
    : needs2faSetup
      ? "/2fa-setup"
      : getDefaultLandingPath(role);

  return {
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      role,
      totpEnabled: user.totpEnabled,
    },
    needs2faVerify,
    needs2faSetup,
    nextUrl,
  };
}
