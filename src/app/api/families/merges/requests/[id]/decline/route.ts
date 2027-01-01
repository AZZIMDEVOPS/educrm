import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { declineMergeRequest } from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const declineSchema = z.object({
  reason: z.string().min(3).max(500),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: requestId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = declineSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter a short reason for declining this merge request." },
      { status: 400 }
    );
  }

  try {
    const declined = await declineMergeRequest({
      requestId,
      reason: parsed.data.reason,
      actor: user,
    });
    return NextResponse.json({ request: declined });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not decline merge request.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
