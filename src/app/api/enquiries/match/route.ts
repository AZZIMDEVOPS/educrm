import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { findPossibleMatches } from "@/server/services/dedup-service";
import { normaliseKenyanPhone } from "@/lib/format";

const matchSchema = z.object({
  phone: z.string().optional(),
  email: z.string().optional(),
  guardianName: z.string().optional(),
  estate: z.string().optional(),
  gradeId: z.string().uuid().optional().or(z.literal("")),
});

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission("enquiry.create");
    const body = await request.json();
    const parsed = matchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid match check input." }, { status: 400 });
    }

    const normalisedPhone = parsed.data.phone
      ? normaliseKenyanPhone(parsed.data.phone)
      : null;

    const matches = await findPossibleMatches({
      phone: parsed.data.phone,
      email: parsed.data.email,
      guardianName: parsed.data.guardianName,
      estate: parsed.data.estate,
      gradeId: parsed.data.gradeId || undefined,
      viewerRole: actor.role,
    });

    return NextResponse.json({
      normalisedPhone,
      matches,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("POST /api/enquiries/match error:", err);
    return NextResponse.json({ error: "Match check failed." }, { status: 500 });
  }
}
