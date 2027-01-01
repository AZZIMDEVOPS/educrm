import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { capacities, grades, intakes, sections } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import {
  processExpiredOffers,
  StageRuleError,
  updateGradeCapacity,
} from "@/server/services/stage-service";

const updateCapacitySchema = z.object({
  intakeId: z.string().uuid(),
  gradeId: z.string().uuid(),
  places: z.number().int().min(0).max(500),
});

export async function GET(request: Request) {
  try {
    await requireApiPermission("settings.pipeline_templates_sla");
    await processExpiredOffers();
    const { searchParams } = new URL(request.url);
    const requestedIntakeId = searchParams.get("intakeId");

    const allIntakes = await db
      .select()
      .from(intakes)
      .orderBy(asc(intakes.year), asc(intakes.term));

    const activeIntake =
      allIntakes.find((i) => i.id === requestedIntakeId) ??
      allIntakes.find((i) => i.isDefault) ??
      allIntakes[0];

    const allSections = await db
      .select()
      .from(sections)
      .orderBy(asc(sections.sortOrder));
    const allGrades = await db
      .select()
      .from(grades)
      .orderBy(asc(grades.sortOrder));

    const capRows = activeIntake
      ? await db
          .select()
          .from(capacities)
          .where(eq(capacities.intakeId, activeIntake.id))
      : [];

    const capByGrade = new Map(capRows.map((c) => [c.gradeId, c]));

    const rows = allSections.map((sec) => ({
      sectionId: sec.id,
      sectionName: sec.name,
      grades: allGrades
        .filter((g) => g.sectionId === sec.id)
        .map((g) => {
          const cap = capByGrade.get(g.id);
          return {
            gradeId: g.id,
            gradeName: g.name,
            places: cap?.places ?? 0,
            reserved: cap?.reserved ?? 0,
            enrolled: cap?.enrolled ?? 0,
          };
        }),
    }));

    return NextResponse.json({
      intakes: allIntakes,
      activeIntakeId: activeIntake?.id ?? null,
      sections: rows,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/capacity error:", err);
    return NextResponse.json({ error: "Failed to load capacity." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireApiPermission("settings.pipeline_templates_sla");
    const body = await request.json();
    const parsed = updateCapacitySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid capacity." },
        { status: 400 }
      );
    }

    const { intakeId, gradeId, places } = parsed.data;
    const out = await updateGradeCapacity({
      intakeId,
      gradeId,
      places,
      actor,
    });

    return NextResponse.json({ ok: true, ...out });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof StageRuleError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("PATCH /api/settings/capacity error:", err);
    return NextResponse.json({ error: "Failed to update capacity." }, { status: 500 });
  }
}
