import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { publicHolidays } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { logAudit } from "@/server/services/audit-service";
import { recalculateOpenResponseClocks } from "@/server/services/clock-and-jobs-service";

const addHolidaySchema = z.object({
  holidayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format."),
  name: z.string().trim().min(2, "Enter a holiday name.").max(120),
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
    .from(publicHolidays)
    .orderBy(asc(publicHolidays.holidayDate));
  return NextResponse.json({ holidays: rows });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = addHolidaySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid holiday." },
      { status: 400 }
    );
  }

  const { saved, recalc } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(publicHolidays)
      .values({
        holidayDate: parsed.data.holidayDate,
        name: parsed.data.name,
      })
      .onConflictDoUpdate({
        target: publicHolidays.holidayDate,
        set: { name: parsed.data.name },
      })
      .returning();
    const r = await recalculateOpenResponseClocks(tx);
    return { saved: row, recalc: r };
  });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.public_holiday_saved",
    entityType: "public_holiday",
    entityId: saved.id,
    afterJson: { ...saved, ...recalc },
  });

  return NextResponse.json({ ok: true, holiday: saved, ...recalc }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing holiday id." }, { status: 400 });

  const result = await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(publicHolidays)
      .where(eq(publicHolidays.id, id))
      .returning();
    if (!deleted) return null;
    const recalc = await recalculateOpenResponseClocks(tx);
    return { deleted, recalc };
  });

  if (!result) return NextResponse.json({ error: "Holiday not found." }, { status: 404 });

  await logAudit({
    userId: user.id,
    userEmail: user.email,
    userRole: user.role,
    action: "settings.public_holiday_deleted",
    entityType: "public_holiday",
    entityId: result.deleted.id,
    beforeJson: result.deleted,
    afterJson: result.recalc,
  });

  return NextResponse.json({ ok: true, ...result.recalc });
}
