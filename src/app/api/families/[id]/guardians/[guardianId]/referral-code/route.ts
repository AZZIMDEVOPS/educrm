import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { ensureReferralCode } from "@/server/services/referral-service";

const paramsSchema = z.object({ id: z.string().uuid(), guardianId: z.string().uuid() });

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string; guardianId: string }> }
) {
  try {
    const actor = await requireApiPermission("family.edit");
    const parsed = paramsSchema.safeParse(await context.params);
    if (!parsed.success) {
      return NextResponse.json({ error: "Guardian not found." }, { status: 404 });
    }
    const code = await ensureReferralCode(
      { familyId: parsed.data.id, guardianId: parsed.data.guardianId },
      actor
    );
    return NextResponse.json({ code });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: "Guardian not found." }, { status: 404 });
    }
    console.error("POST referral-code error:", err);
    return NextResponse.json({ error: "Could not create a referral code." }, { status: 500 });
  }
}
