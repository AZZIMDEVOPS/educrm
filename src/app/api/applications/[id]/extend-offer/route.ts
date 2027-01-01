import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { extendOffer, StageRuleError } from "@/server/services/stage-service";

const extendOfferSchema = z.object({
  offerExpiresAt: z.string().min(1, "Choose a new expiry date."),
  reason: z.string().max(500).optional(),
  waitlistBypassReason: z.string().max(1000).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = extendOfferSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Choose a new expiry date." },
      { status: 400 }
    );
  }

  try {
    const result = await extendOffer({
      applicationId: id,
      offerExpiresAt: parsed.data.offerExpiresAt,
      reason: parsed.data.reason,
      waitlistBypassReason: parsed.data.waitlistBypassReason,
      actor: user,
    });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof StageRuleError) {
      return NextResponse.json(
        { error: err.message, code: err.code, details: err.details },
        { status: 400 }
      );
    }
    const msg = err instanceof Error ? err.message : "Could not extend offer.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
