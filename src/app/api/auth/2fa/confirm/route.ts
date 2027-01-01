import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { getSessionUser } from "@/server/auth/session";
import { verifyTotpCode } from "@/server/auth/totp";
import { getDefaultLandingPath } from "@/server/auth/rbac";
import { logAudit } from "@/server/services/audit-service";

const schema = z.object({
  code: z.string().trim().min(6, "Enter the 6-digit code from your authenticator app."),
});

export async function POST(request: Request) {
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

  if (!dbUser?.totpSecretEnc) {
    return NextResponse.json(
      { error: "Start two-factor setup first to generate a QR code." },
      { status: 400 }
    );
  }

  const ok = verifyTotpCode(dbUser.totpSecretEnc, parsed.data.code);
  if (!ok) {
    return NextResponse.json(
      { error: "That code did not match. Check the time on your phone and try again." },
      { status: 400 }
    );
  }

  await db
    .update(users)
    .set({ totpEnabled: true, updatedAt: new Date() })
    .where(eq(users.id, sessionUser.id));

  await db
    .update(sessions)
    .set({ twoFactorVerified: true })
    .where(eq(sessions.id, sessionUser.sessionId));

  await logAudit({
    userId: sessionUser.id,
    userEmail: sessionUser.email,
    userRole: sessionUser.role,
    action: "auth.2fa_enabled",
    entityType: "user",
    entityId: sessionUser.id,
  });

  return NextResponse.json({
    ok: true,
    nextUrl: getDefaultLandingPath(sessionUser.role),
  });
}
