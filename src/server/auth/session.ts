import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { generateSecureToken, hashToken } from "./password";
import {
  Capability,
  UserRole,
  hasCapability,
  requiresMandatoryTwoFactor,
} from "./rbac";
import { isDemoAccessOpen, isDemoAccount, skipsTwoFactor } from "./demo-access";
import { getRequestMeta } from "@/server/services/audit-service";

export const SESSION_COOKIE_NAME = "mec_one_session";
const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes (USR-04)
const ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  sectionSlugs: string[];
  totpEnabled: boolean;
  sessionId: string;
  twoFactorVerified: boolean;
}

export async function createSession(
  userId: string,
  twoFactorVerified: boolean
): Promise<string> {
  const rawToken = generateSecureToken(32);
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);
  const meta = await getRequestMeta();

  await db.insert(sessions).values({
    userId,
    tokenHash,
    twoFactorVerified,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    lastActiveAt: now,
    expiresAt,
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });

  return rawToken;
}

export async function destroyCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (rawToken) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(rawToken)));
  }
  cookieStore.delete(SESSION_COOKIE_NAME);
}

function mustSetUpTwoFactor(user: SessionUser): boolean {
  return requiresMandatoryTwoFactor(user.role) && !user.totpEnabled && !skipsTwoFactor(user);
}

/**
 * Returns the active session user, enforcing 30-minute idle timeout and active user status.
 * Does NOT redirect — safe for API routes and layout checks.
 */
export async function getSessionUser(options?: {
  allowPendingTwoFactor?: boolean;
}): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!rawToken) return null;

  const tokenHash = hashToken(rawToken);
  const rows = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  const now = Date.now();
  const isExpired = row.session.expiresAt.getTime() <= now;
  const isIdle = now - row.session.lastActiveAt.getTime() > IDLE_TIMEOUT_MS;

  const isClosedDemo = isDemoAccount(row.user) && !isDemoAccessOpen();

  if (isExpired || isIdle || isClosedDemo || row.user.status !== "active") {
    await db.delete(sessions).where(eq(sessions.id, row.session.id));
    return null;
  }

  // Touch lastActiveAt (throttled to >60s to avoid write spam)
  if (now - row.session.lastActiveAt.getTime() > 60_000) {
    await db
      .update(sessions)
      .set({ lastActiveAt: new Date(now) })
      .where(eq(sessions.id, row.session.id));
  }

  const sessionUser: SessionUser = {
    id: row.user.id,
    name: row.user.name,
    email: row.user.email,
    role: row.user.role as UserRole,
    sectionSlugs: row.user.sectionSlugs ?? [],
    totpEnabled: row.user.totpEnabled,
    sessionId: row.session.id,
    twoFactorVerified: row.session.twoFactorVerified,
  };

  if (!options?.allowPendingTwoFactor) {
    if (
      (sessionUser.totpEnabled && !sessionUser.twoFactorVerified) ||
      mustSetUpTwoFactor(sessionUser)
    ) {
      return null;
    }
  }

  return sessionUser;
}

/**
 * Server Component guard: ensures user is signed in AND has completed required 2FA.
 */
export async function requirePageAuth(): Promise<SessionUser> {
  const pending = await getSessionUser({ allowPendingTwoFactor: true });
  if (!pending) {
    redirect("/login");
  }
  if (pending.totpEnabled && !pending.twoFactorVerified) {
    redirect("/2fa-verify");
  }
  if (mustSetUpTwoFactor(pending)) {
    redirect("/2fa-setup");
  }
  return pending;
}

/**
 * API route guard: returns SessionUser or throws Response(401/403).
 */
export async function requireApiPermission(
  capability?: Capability
): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) {
    throw new Response(JSON.stringify({ error: "Authentication required" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (capability && !hasCapability(user.role, capability)) {
    throw new Response(JSON.stringify({ error: "You do not have permission for this action" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }
  return user;
}
