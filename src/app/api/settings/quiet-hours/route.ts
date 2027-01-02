import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import { getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";
import { getCurrentEmailDeliveryStatus } from "@/server/services/mailbox-connection-service";
import { getQuietHoursConfig } from "@/server/services/quiet-hours";

const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM format (00:00 to 23:59).");

const quietHoursSchema = z.object({
  start: hhmmSchema.optional(),
  end: hhmmSchema.optional(),
  pauseOnHolidays: z.boolean().optional(),
  pauseOnSundays: z.boolean().optional(),
});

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

  const raw = await req.json().catch(() => null);
  const parsed = quietHoursSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid quiet hours configuration." },
      { status: 400 }
    );
  }

  const prev = await getQuietHoursConfig();
  const next = {
    start: parsed.data.start ?? prev.start,
    end: parsed.data.end ?? prev.end,
    pauseOnHolidays: parsed.data.pauseOnHolidays ?? prev.pauseOnHolidays,
    pauseOnSundays: parsed.data.pauseOnSundays ?? prev.pauseOnSundays,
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
