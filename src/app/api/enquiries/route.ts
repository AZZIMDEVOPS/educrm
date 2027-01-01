import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { createEnquiry } from "@/server/services/enquiry-service";

const createEnquirySchema = z.object({
  channel: z.enum([
    "website",
    "email",
    "telephone",
    "walk_in",
    "open_day",
    "qr_code",
    "referral",
    "other_manual",
  ]),
  phone: z.string().trim().min(9, "Enter a valid phone number."),
  guardianName: z.string().trim().min(2, "Enter the parent or guardian's name."),
  guardianEmail: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  estate: z.string().trim().max(120).optional(),
  childName: z.string().trim().min(1, "Enter the child's name."),
  gradeId: z.string().uuid("Choose the grade wanted."),
  intakeId: z.string().uuid("Choose an intake."),
  notes: z.string().trim().max(2000).optional(),
  whoTookCall: z.string().trim().max(120).optional(),
  sourceId: z.string().uuid().optional().or(z.literal("")),
  referralCode: z.string().trim().max(40).optional(),
  otherChannelName: z.string().trim().max(80).optional(),
  admissionsServiceConsent: z.literal(true, {
    errorMap: () => ({
      message: "Confirm the parent agreed to be contacted about this enquiry.",
    }),
  }),
  marketingConsent: z.boolean().default(false),
  attachToFamilyId: z.string().uuid().nullable().optional(),
  clientSubmissionId: z.string().max(80).optional(),
});

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission("enquiry.create");
    const body = await request.json();
    const parsed = createEnquirySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the required fields." },
        { status: 400 }
      );
    }

    const result = await createEnquiry(
      {
        ...parsed.data,
        guardianEmail: parsed.data.guardianEmail || undefined,
        sourceId: parsed.data.sourceId || undefined,
      },
      actor
    );

    return NextResponse.json({ ok: true, enquiry: result }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("POST /api/enquiries error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not save the enquiry. Your entries are kept — try again.",
      },
      { status: 400 }
    );
  }
}
