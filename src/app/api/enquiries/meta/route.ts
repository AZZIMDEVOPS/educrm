import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  capacities,
  grades,
  intakes,
  sections,
  sources,
  systemSettings,
} from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { previewNextStepDue } from "@/server/services/enquiry-service";
import { pickRotaOwnerForSection } from "@/server/services/assign-service";
import { markTimeConsciousDefault } from "@/lib/current-intake";

export async function GET() {
  try {
    const actor = await requireApiPermission("enquiry.create");

    const [
      sectionRows,
      gradeRows,
      intakeRows,
      capRows,
      eventSources,
      wordingRow,
      nextStepDue,
    ] = await Promise.all([
      db.select().from(sections).where(eq(sections.isActive, true)).orderBy(asc(sections.sortOrder)),
      db.select().from(grades).where(eq(grades.isActive, true)).orderBy(asc(grades.sortOrder)),
      db.select().from(intakes).where(eq(intakes.isActive, true)).orderBy(asc(intakes.year), asc(intakes.term)),
      db.select().from(capacities),
      db.select().from(sources).where(eq(sources.channel, "open_day")),
      db.select().from(systemSettings).where(eq(systemSettings.key, "consent_wording")).limit(1),
      previewNextStepDue(actor),
    ]);

    // Precompute rota preview per section
    const rotaBySection: Record<string, { userId: string; name: string; reason: string }> = {};
    for (const sec of sectionRows) {
      const preview = await pickRotaOwnerForSection(sec.slug, sec.name);
      if (preview) {
        rotaBySection[sec.id] = { userId: preview.userId, name: preview.name, reason: preview.reason };
      }
    }

    const wording = (wordingRow[0]?.value as {
      version?: string;
      admissionsText?: string;
      marketingText?: string;
    }) ?? {};

    return NextResponse.json({
      sections: sectionRows.map((s) => ({
        id: s.id,
        slug: s.slug,
        name: s.name,
        grades: gradeRows
          .filter((g) => g.sectionId === s.id)
          .map((g) => ({ id: g.id, name: g.name, sectionId: s.id })),
      })),
      intakes: markTimeConsciousDefault(intakeRows),
      capacities: capRows.map((c) => ({
        intakeId: c.intakeId,
        gradeId: c.gradeId,
        places: c.places,
        left: Math.max(0, c.places - c.enrolled - c.reserved),
      })),
      eventSources: eventSources.map((s) => ({ id: s.id, name: s.name })),
      rotaBySection,
      consentWording: {
        version: wording.version ?? "v1-2026-12",
        admissionsText:
          wording.admissionsText ??
          "We will keep your details to answer this enquiry. You can ask us to delete them at any time.",
        marketingText:
          wording.marketingText ??
          "They also want school news and event invitations",
      },
      nextStepDue,
      viewerId: actor.id,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/enquiries/meta error:", err);
    return NextResponse.json({ error: "Failed to load form options." }, { status: 500 });
  }
}
