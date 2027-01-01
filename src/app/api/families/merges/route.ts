import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  executeFamilyMerge,
  listMergesOverview,
} from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const executeMergeSchema = z.object({
  sourceFamilyId: z.string().uuid(),
  targetFamilyId: z.string().uuid(),
  mergeRequestId: z.string().uuid().optional(),
  combineGuardians: z
    .array(
      z.object({
        sourceGuardianId: z.string().uuid(),
        targetGuardianId: z.string().uuid(),
      })
    )
    .optional(),
  combineChildren: z
    .array(
      z.object({
        sourceChildId: z.string().uuid(),
        targetChildId: z.string().uuid(),
        keepApplicationByIntake: z.record(z.string(), z.string().uuid()).optional(),
      })
    )
    .optional(),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const overview = await listMergesOverview(user);
    return NextResponse.json(overview);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load merges." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = executeMergeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid merge payload." }, { status: 400 });
  }

  try {
    const merge = await executeFamilyMerge({
      ...parsed.data,
      actor: user,
    });
    return NextResponse.json({ merge }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not merge families.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
