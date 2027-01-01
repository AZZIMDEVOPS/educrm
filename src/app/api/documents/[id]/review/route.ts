import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { reviewDocument } from "@/server/services/document-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const reviewSchema = z.object({
  decision: z.enum(["verified", "rejected"]),
  rejectionReason: z.string().max(500).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: documentId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = reviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid review payload." }, { status: 400 });
  }

  try {
    const updated = await reviewDocument({
      documentId,
      decision: parsed.data.decision,
      rejectionReason: parsed.data.rejectionReason,
      actor: user,
    });
    return NextResponse.json({ document: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not update document.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
