import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { getSessionUser } from "@/server/auth/session";
import { verifyTotpCode } from "@/server/auth/totp";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { logAudit } from "@/server/services/audit-service";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

const schema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit authenticator code."),
});

export async function POST(request: Request) {
  const ip = getRealClientIp(request);
  const rl = checkPublicRateLimit("auth_2fa", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many verification attempts. Wait a few minutes and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  const sessionUser = await getSessionUser({ allowPendingTwoFactor: true });
  if (!sessionUser) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const body = await request.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid code." },
      { status: 400 }
    );
  }

  const [dbUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, sessionUser.id))
    .limit(1);

  if (!dbUser?.totpSecretEnc || !dbUser.totpEnabled) {
    return NextResponse.json({ error: "Two-factor is not enabled." }, { status: 400 });
  }

  const ok = verifyTotpCode(dbUser.totpSecretEnc, parsed.data.code);
  if (!ok) {
    await logAudit({
      userId: sessionUser.id,
      userEmail: sessionUser.email,
      userRole: sessionUser.role,
      action: "auth.2fa_failed",
      entityType: "user",
      entityId: sessionUser.id,
    });
    return NextResponse.json(
      { error: "That code did not match. Try the current 6-digit code in your app." },
      { status: 401 }
    );
  }

  await db
    .update(sessions)
    .set({ twoFactorVerified: true })
    .where(eq(sessions.id, sessionUser.sessionId));

  await logAudit({
    userId: sessionUser.id,
    userEmail: sessionUser.email,
    userRole: sessionUser.role,
    action: "auth.2fa_verified",
    entityType: "user",
    entityId: sessionUser.id,
  });

  return NextResponse.json({
    ok: true,
    nextUrl: getDefaultLandingPath(sessionUser.role),
  });
}
