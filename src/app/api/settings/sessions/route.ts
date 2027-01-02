import { NextRequest, NextResponse } from "next/server";
import { desc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";

const revokeSchema = z
  .object({
    sessionId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.sessionId || v.userId), {
    message: "Provide a sessionId or userId to revoke.",
  });

/**
 * Super Admin active session inventory (never returns session tokens or hashes).
 */
export async function GET() {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const now = new Date();
    const rows = await db
      .select({
        sessionId: sessions.id,
        userId: sessions.userId,
        userName: users.name,
        userEmail: users.email,
        userRole: users.role,
        ipAddress: sessions.ipAddress,
        userAgent: sessions.userAgent,
        twoFactorVerified: sessions.twoFactorVerified,
        lastActiveAt: sessions.lastActiveAt,
        expiresAt: sessions.expiresAt,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(gt(sessions.expiresAt, now))
      .orderBy(desc(sessions.lastActiveAt))
      .limit(100);

    return NextResponse.json({
      sessions: rows.map((r) => ({
        ...r,
        isCurrent: r.sessionId === actor.sessionId,
      })),
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/sessions error:", err);
    return NextResponse.json({ error: "Failed to load active sessions." }, { status: 500 });
  }
}

/**
 * Super Admin session revocation (single session or all sessions for a user).
 */
export async function DELETE(req: NextRequest) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const raw = await req.json().catch(() => null);
    const parsed = revokeSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request." },
        { status: 400 }
      );
    }

    if (parsed.data.sessionId) {
      const removed = await db
        .delete(sessions)
        .where(eq(sessions.id, parsed.data.sessionId))
        .returning({ id: sessions.id, userId: sessions.userId });

      if (removed.length === 0) {
        return NextResponse.json({ error: "Session not found or already ended." }, { status: 404 });
      }

      await logAudit({
        userId: actor.id,
        userEmail: actor.email,
        userRole: actor.role,
        action: "auth.session_revoked_admin",
        entityType: "session",
        entityId: parsed.data.sessionId,
        afterJson: { targetUserId: removed[0].userId },
      });

      return NextResponse.json({ ok: true, revokedCount: removed.length });
    }

    const removed = await db
      .delete(sessions)
      .where(eq(sessions.userId, parsed.data.userId!))
      .returning({ id: sessions.id });

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "auth.user_sessions_revoked_admin",
      entityType: "user",
      entityId: parsed.data.userId!,
      afterJson: { revokedCount: removed.length },
    });

    return NextResponse.json({ ok: true, revokedCount: removed.length });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("DELETE /api/settings/sessions error:", err);
    return NextResponse.json({ error: "Failed to revoke session." }, { status: 500 });
  }
}
