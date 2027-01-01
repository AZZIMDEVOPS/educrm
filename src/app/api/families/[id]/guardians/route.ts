import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  ForbiddenError,
  NotFoundError,
  upsertFamilyGuardian,
} from "@/server/services/family-service";

const schema = z.object({
  guardianId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2, "Enter the guardian's full name.").max(120),
  relationship: z.string().trim().min(1).max(60).default("Parent"),
  phonePrimary: z.string().trim().min(9, "Enter a valid Kenyan phone number."),
  email: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  estate: z.string().trim().max(120).optional(),
  preferredChannel: z.enum(["telephone", "email", "walk_in"]).optional().default("telephone"),
  preferredLanguage: z.enum(["en", "sw"]).optional().default("en"),
  preferredTimeNote: z.string().trim().max(160).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireApiPermission();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid guardian details." },
        { status: 400 }
      );
    }

    const res = await upsertFamilyGuardian(
      {
        familyId: id,
        guardianId: parsed.data.guardianId ?? null,
        name: parsed.data.name,
        relationship: parsed.data.relationship,
        phonePrimary: parsed.data.phonePrimary,
        email: parsed.data.email || null,
        estate: parsed.data.estate || null,
        preferredChannel: parsed.data.preferredChannel,
        preferredLanguage: parsed.data.preferredLanguage,
        preferredTimeNote: parsed.data.preferredTimeNote || null,
      },
      actor
    );

    return NextResponse.json({
      ok: true,
      guardian: res.guardian,
      possibleMatches: res.possibleMatches,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save guardian." },
      { status: 400 }
    );
  }
}
