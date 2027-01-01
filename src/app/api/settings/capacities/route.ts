import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { capacities, grades, intakes, sections } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  processExpiredOffers,
  StageRuleError,
  updateGradeCapacity,
} from "@/server/services/stage-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await processExpiredOffers();

  const intakeIdParam = req.nextUrl.searchParams.get("intakeId");
  const [intakeRows, gradeRows] = await Promise.all([
    db.select().from(intakes).where(eq(intakes.isActive, true)).orderBy(asc(intakes.year), asc(intakes.term)),
    db
      .select({
        gradeId: grades.id,
        gradeName: grades.name,
        sectionId: sections.id,
        sectionName: sections.name,
        sectionSlug: sections.slug,
      })
      .from(grades)
      .innerJoin(sections, eq(sections.id, grades.sectionId))
      .where(eq(grades.isActive, true))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
  ]);

  const activeIntake =
    intakeRows.find((i) => i.id === intakeIdParam) ??
    intakeRows.find((i) => i.isDefault) ??
    intakeRows[0] ??
    null;

  const capRows = activeIntake
    ? await db.select().from(capacities).where(eq(capacities.intakeId, activeIntake.id))
    : [];
  const capByGrade = new Map(capRows.map((c) => [c.gradeId, c]));

  const rows = gradeRows.map((g) => {
    const c = capByGrade.get(g.gradeId);
    const places = c?.places ?? 0;
    const reserved = c?.reserved ?? 0;
    const enrolled = c?.enrolled ?? 0;
    return {
      ...g,
      intakeId: activeIntake?.id ?? null,
      places,
      reserved,
      enrolled,
      available: places - reserved - enrolled,
      overCapacity: reserved + enrolled > places,
    };
  });

  return NextResponse.json({
    intakes: intakeRows.map((i) => ({ id: i.id, name: i.name, isDefault: i.isDefault })),
    selectedIntakeId: activeIntake?.id ?? null,
    rows,
  });
}

const updateCapacitySchema = z.object({
  intakeId: z.string().uuid(),
  gradeId: z.string().uuid(),
  places: z.number().int().min(0).max(500),
});

export async function PUT(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = updateCapacitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Enter a valid number of places." },
      { status: 400 }
    );
  }

  try {
    const out = await updateGradeCapacity({ ...parsed.data, actor: user });
    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof StageRuleError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Could not update capacity.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
