import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { workingHours } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";
import { recalculateOpenResponseClocks } from "@/server/services/clock-and-jobs-service";

const updateSchema = z.object({
  days: z.array(
    z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      isOpen: z.boolean(),
      openTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
      closeTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
    })
  ),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rows = await db
    .select()
    .from(workingHours)
    .orderBy(asc(workingHours.dayOfWeek));
  return NextResponse.json({ days: rows });
}

export async function PUT(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid working hours." },
      { status: 400 }
    );
  }

  for (const d of parsed.data.days) {
    if (d.isOpen && (!d.openTime || !d.closeTime || d.closeTime <= d.openTime)) {
      return NextResponse.json(
        { error: "Close time must be after open time for every open day." },
        { status: 400 }
      );
    }
  }

  const recalc = await db.transaction(async (tx) => {
    for (const d of parsed.data.days) {
      await tx
        .insert(workingHours)
        .values({
          dayOfWeek: d.dayOfWeek,
          isOpen: d.isOpen,
          openTime: d.isOpen ? d.openTime : null,
          closeTime: d.isOpen ? d.closeTime : null,
        })
        .onConflictDoUpdate({
          target: workingHours.dayOfWeek,
          set: {
            isOpen: d.isOpen,
            openTime: d.isOpen ? d.openTime : null,
            closeTime: d.isOpen ? d.closeTime : null,
          },
        });
    }
    return recalculateOpenResponseClocks(tx);
  });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.working_hours_updated",
    entityType: "working_hours",
    afterJson: { days: parsed.data.days, ...recalc },
  });

  const rows = await db
    .select()
    .from(workingHours)
    .orderBy(asc(workingHours.dayOfWeek));
  return NextResponse.json({ ok: true, days: rows, ...recalc });
}
