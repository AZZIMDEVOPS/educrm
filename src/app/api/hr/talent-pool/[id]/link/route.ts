import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  HrRecruitmentError,
  linkTalentPoolCandidateToJob,
} from "@/server/services/hr-recruitment-service";

const linkSchema = z.object({
  jobPosition: z.string().trim().min(2, "Specify the job position.").max(160),
  department: z.string().max(120).optional(),
  internalNotes: z.string().max(2000).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid candidate ID." }, { status: 400 });
  }

  try {
    const parsed = linkSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid link request." },
        { status: 400 }
      );
    }
    const result = await linkTalentPoolCandidateToJob(id, parsed.data, user);
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (err) {
    if (err instanceof HrRecruitmentError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Failed to link candidate." }, { status: 500 });
  }
}
