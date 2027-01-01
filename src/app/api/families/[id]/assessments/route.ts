import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { recordAssessmentResult } from "@/server/services/visit-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const assessmentSchema = z.object({
  applicationId: z.string().uuid(),
  visitId: z.string().uuid().optional().nullable(),
  areas: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  scoreSummary: z.string().max(200).optional(),
  assessorId: z.string().uuid().optional().nullable(),
  comments: z.string().max(1000).optional(),
  recommendation: z.enum(["admit", "admit_with_support", "not_admitted"]),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: familyId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = assessmentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Check the assessment details and try again." },
      { status: 400 }
    );
  }

  try {
    const result = await recordAssessmentResult({
      familyId,
      applicationId: parsed.data.applicationId,
      visitId: parsed.data.visitId ?? null,
      areas: parsed.data.areas,
      scoreSummary: parsed.data.scoreSummary,
      assessorId: parsed.data.assessorId ?? null,
      comments: parsed.data.comments,
      recommendation: parsed.data.recommendation,
      actor: user,
    });
    return NextResponse.json({ assessment: result }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not record assessment.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
