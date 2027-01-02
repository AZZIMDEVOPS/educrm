import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import {
  createSession,
  requireApiPermission,
} from "@/server/auth/session";
import { isDemoAccount } from "@/server/auth/demo-access";
import {
  hashPassword,
  validatePasswordPolicy,
  verifyPassword,
} from "@/server/auth/password";
import { logAudit } from "@/server/services/audit-service";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

const schema = z.object({
  currentPassword: z.string().min(1, "Enter your current password.").max(128),
  newPassword: z.string().min(10, "New password must be at least 10 characters.").max(128),
  confirmPassword: z.string().min(1, "Confirm your new password.").max(128),
});

export async function POST(request: Request) {
  try {
    const ip = getRealClientIp(request);
    const rl = checkPublicRateLimit("auth_password_change", ip);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many password change attempts. Please wait a few minutes and try again." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const actor = await requireApiPermission();
    if (isDemoAccount(actor)) {
      return NextResponse.json(
        { error: "The password of a shared demo sign-in cannot be changed here." },
        { status: 403 }
      );
    }
    const body = await request.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input." },
        { status: 400 }
      );
    }

    if (parsed.data.newPassword !== parsed.data.confirmPassword) {
      return NextResponse.json(
        { error: "New password and confirmation do not match." },
        { status: 400 }
      );
    }

    if (parsed.data.currentPassword === parsed.data.newPassword) {
      return NextResponse.json(
        { error: "Choose a new password different from your current one." },
        { status: 400 }
      );
    }

    const policyErr = validatePasswordPolicy(parsed.data.newPassword);
    if (policyErr) {
      return NextResponse.json({ error: policyErr }, { status: 400 });
    }

    const [dbUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, actor.id))
      .limit(1);

    if (!dbUser?.passwordHash) {
      return NextResponse.json(
        { error: "Password sign-in is not configured for this account." },
        { status: 400 }
      );
    }

    const valid = await verifyPassword(parsed.data.currentPassword, dbUser.passwordHash);
    if (!valid) {
      return NextResponse.json(
        { error: "Current password is incorrect." },
        { status: 401 }
      );
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({
        passwordHash: newHash,
        failedLoginCount: 0,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, actor.id));

    // End ALL existing sessions for this user, then issue a fresh session for this browser
    const revoked = await db
      .delete(sessions)
      .where(eq(sessions.userId, actor.id))
      .returning({ id: sessions.id });

    await createSession(actor.id, actor.twoFactorVerified);

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "auth.password_changed",
      entityType: "user",
      entityId: actor.id,
      afterJson: { sessionsRevoked: revoked.length },
    });

    return NextResponse.json({
      ok: true,
      message: "Password updated. All other sessions have been signed out.",
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("POST /api/auth/change-password error:", err);
    return NextResponse.json(
      { error: "Could not change password right now. Please try again." },
      { status: 500 }
    );
  }
}
