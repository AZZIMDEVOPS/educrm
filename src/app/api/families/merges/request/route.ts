import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { requestFamilyMerge } from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const requestSchema = z.object({
  sourceFamilyId: z.string().uuid(),
  targetFamilyId: z.string().uuid(),
  reason: z.string().min(3).max(500),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter a short reason for the merge request." },
      { status: 400 }
    );
  }

  try {
    const requestRow = await requestFamilyMerge({
      ...parsed.data,
      actor: user,
    });
    return NextResponse.json({ request: requestRow }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not submit merge request.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
