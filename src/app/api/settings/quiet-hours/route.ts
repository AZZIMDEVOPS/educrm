import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import { getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";
import { getCurrentEmailDeliveryStatus } from "@/server/services/mailbox-connection-service";
import { getQuietHoursConfig } from "@/server/services/quiet-hours";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [quietHours, deliveryStatus] = await Promise.all([
    getQuietHoursConfig(),
    getCurrentEmailDeliveryStatus(),
  ]);
  return NextResponse.json({ quietHours, deliveryStatus });
}

export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json();
  const prev = await getQuietHoursConfig();
  const next = {
    start: typeof body.start === "string" && /^\d{2}:\d{2}$/.test(body.start) ? body.start : prev.start,
    end: typeof body.end === "string" && /^\d{2}:\d{2}$/.test(body.end) ? body.end : prev.end,
    pauseOnHolidays:
      typeof body.pauseOnHolidays === "boolean" ? body.pauseOnHolidays : prev.pauseOnHolidays,
    pauseOnSundays:
      typeof body.pauseOnSundays === "boolean" ? body.pauseOnSundays : prev.pauseOnSundays,
  };

  await db
    .insert(systemSettings)
    .values({
      key: "quiet_hours",
      value: next,
      description: "Quiet hours window (Africa/Nairobi), public holiday pause, and optional Sunday pause",
      updatedBy: user.id,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: next, updatedBy: user.id, updatedAt: new Date() },
    });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.quiet_hours_updated",
    entityType: "system_setting",
    entityId: "quiet_hours",
    beforeJson: prev,
    afterJson: next,
  });

  return NextResponse.json({ quietHours: next });
}
