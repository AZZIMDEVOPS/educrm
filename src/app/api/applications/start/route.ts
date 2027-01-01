import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { applications, grades } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { createEnquiry } from "@/server/services/enquiry-service";
import { getFormForStaff } from "@/server/services/application-form-service";

const startDirectApplicationSchema = z.object({
  childName: z.string().trim().min(2, "Enter the learner's full name.").max(120),
  guardianName: z.string().trim().min(2, "Enter the parent or guardian's full name.").max(160),
  phone: z.string().trim().min(7, "Enter a valid phone number.").max(40),
  email: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  gradeId: z.string().uuid("Choose a grade."),
  intakeId: z.string().uuid("Choose an intake."),
});

/**
 * Starts a school application directly without requiring a prior enquiry step.
 * Creates the family/child/application record at stage `application_started` and opens the official form.
 */
export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("family.edit");
    const body = await req.json();
    const parsed = startDirectApplicationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the required fields." },
        { status: 400 }
      );
    }

    const { childName, guardianName, phone, email, gradeId, intakeId } = parsed.data;

    const created = await createEnquiry(
      {
        channel: "walk_in",
        phone,
        guardianName,
        guardianEmail: email || undefined,
        childName,
        gradeId,
        intakeId,
        notes: "Direct school application started by admissions staff.",
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      actor
    );

    const [gradeInfo] = await db
      .select({ name: grades.name })
      .from(grades)
      .where(eq(grades.id, gradeId))
      .limit(1);
    const isCambridge = (gradeInfo?.name ?? "").toLowerCase().startsWith("cambridge");

    // Mark directly as application_started (skipping enquiry-only status)
    await db
      .update(applications)
      .set({
        stage: "application_started",
        firstSourceLabel: isCambridge ? "Direct application (Cambridge)" : "Direct application",
        ...(isCambridge ? { curriculum: "bic" } : {}),
        updatedAt: new Date(),
      })
      .where(eq(applications.id, created.applicationId));

    // Ensure the application_forms record exists and prefill is initialised
    await getFormForStaff(created.applicationId, actor);

    return NextResponse.json({
      ok: true,
      familyId: created.familyId,
      applicationId: created.applicationId,
      reference: created.reference,
      formUrl: `/families/${created.familyId}/application-form/${created.applicationId}`,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    const msg = err instanceof Error ? err.message : "Could not start the application.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
