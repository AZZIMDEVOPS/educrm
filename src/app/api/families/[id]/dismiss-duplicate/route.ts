import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { dismissDuplicateFlag } from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const dismissSchema = z.object({
  applicationId: z.string().uuid(),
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

  const parsed = dismissSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "applicationId is required." }, { status: 400 });
  }

  try {
    const updated = await dismissDuplicateFlag({
      familyId,
      applicationId: parsed.data.applicationId,
      actor: user,
    });
    return NextResponse.json({ application: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not dismiss match.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
