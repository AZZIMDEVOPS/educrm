import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { documentTypes, sections } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { updateDocumentTypeRule } from "@/server/services/stage-service";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (
    !hasCapability(user.role, "settings.pipeline_templates_sla") &&
    !hasCapability(user.role, "settings.users_and_system")
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [docTypeRows, sectionRows] = await Promise.all([
    db.select().from(documentTypes).where(eq(documentTypes.isActive, true)).orderBy(asc(documentTypes.sortOrder)),
    db.select({ slug: sections.slug, name: sections.name }).from(sections).where(eq(sections.isActive, true)).orderBy(asc(sections.sortOrder)),
  ]);

  return NextResponse.json({
    documentTypes: docTypeRows.map((d) => ({
      id: d.id,
      slug: d.slug,
      name: d.name,
      requiredBeforeStage: d.requiredBeforeStage,
      exemptSectionSlugs: d.exemptSectionSlugs ?? [],
    })),
    sections: sectionRows,
  });
}

const updateDocRuleSchema = z.object({
  documentTypeId: z.string().uuid(),
  requiredBeforeStage: z
    .enum(["application_complete", "interview_or_assessment", "offer_issued"])
    .nullable(),
  exemptSectionSlugs: z.array(z.string()).default([]),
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

  const parsed = updateDocRuleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid document rule." },
      { status: 400 }
    );
  }

  try {
    const updated = await updateDocumentTypeRule({
      documentTypeId: parsed.data.documentTypeId,
      requiredBeforeStage: parsed.data.requiredBeforeStage,
      exemptSectionSlugs: parsed.data.exemptSectionSlugs,
      actor: user,
    });
    return NextResponse.json({ ok: true, documentType: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not update document rule.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
