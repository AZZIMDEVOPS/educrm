import { NextResponse } from "next/server";
import { destroyCurrentSession, getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";

export async function POST() {
  const user = await getSessionUser({ allowPendingTwoFactor: true });
  if (user) {
    await logAudit({
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      action: "auth.logout",
      entityType: "user",
      entityId: user.id,
    });
  }
  await destroyCurrentSession();
  return NextResponse.json({ ok: true });
}
