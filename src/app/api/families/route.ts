import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { intakes, sections, users } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import {
  ForbiddenError,
  listFamilies,
} from "@/server/services/family-service";
import { listOverdueFollowUpTasks } from "@/server/services/overdue-service";

export async function GET(request: Request) {
  try {
    const actor = await requireApiPermission();
    const { searchParams } = new URL(request.url);

    const intakeId = searchParams.get("intakeId") ?? searchParams.get("intake") ?? undefined;
    const sectionId = searchParams.get("sectionId") ?? searchParams.get("section") ?? undefined;
    const ownerId = searchParams.get("ownerId") ?? searchParams.get("owner") ?? undefined;
    const overdue = searchParams.get("overdue") === "1";

    const [familiesList, intakeRows, sectionRows, ownerRows, overdueResult] = await Promise.all([
      listFamilies(
        {
          q: searchParams.get("q") ?? undefined,
          intakeId,
          sectionId,
          gradeId: searchParams.get("gradeId") ?? searchParams.get("grade") ?? undefined,
          stage: searchParams.get("stage") ?? undefined,
          everStage: searchParams.get("everStage") ?? undefined,
          week: searchParams.get("week") ?? undefined,
          ownerId,
          channel: searchParams.get("channel") ?? undefined,
          source: searchParams.get("source") ?? undefined,
          lostReasonId: searchParams.get("lostReason") ?? undefined,
          responseStatus: searchParams.get("responseStatus") ?? undefined,
          overdue,
          capacityState:
            searchParams.get("capacity") === "tracked" ||
            searchParams.get("capacity") === "untracked"
              ? (searchParams.get("capacity") as "tracked" | "untracked")
              : undefined,
          flag: searchParams.get("flag") ?? undefined,
        },
        actor
      ),
      db
        .select({ id: intakes.id, name: intakes.name })
        .from(intakes)
        .where(eq(intakes.isActive, true))
        .orderBy(asc(intakes.year), asc(intakes.term)),
      db
        .select({ id: sections.id, name: sections.name })
        .from(sections)
        .where(eq(sections.isActive, true))
        .orderBy(asc(sections.sortOrder)),
      actor.role === "front_office"
        ? Promise.resolve([])
        : db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(eq(users.status, "active"))
            .orderBy(asc(users.name)),
      overdue && actor.role !== "front_office"
        ? listOverdueFollowUpTasks({
            intakeId,
            sectionId,
            ownerId: actor.role === "admissions_officer" ? actor.id : ownerId,
          })
        : Promise.resolve(null),
    ]);

    return NextResponse.json({
      families: familiesList,
      overdueTasks: overdueResult?.tasks ?? null,
      overdueChildCount: overdueResult?.childCount ?? null,
      filters: {
        intakes: intakeRows,
        sections: sectionRows,
        owners: ownerRows,
      },
    });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/families error:", err);
    return NextResponse.json({ error: "Failed to load families." }, { status: 500 });
  }
}
