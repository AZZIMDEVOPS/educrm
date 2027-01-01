import { NextRequest } from "next/server";
import { z } from "zod";
import { normalisePhone } from "@/lib/format";
import { EMAIL_PATTERN } from "@/lib/application-form";
import { fail, handlePublic, ok, readJson } from "@/server/application-form-http";
import { verifyAltchaPayload } from "@/server/security/altcha";
import {
  startApplicationFromEnquiry,
  startApplicationOnWebsite,
} from "@/server/services/application-form-service";
import { recordLinkedWebsiteSubmission } from "@/server/services/website-leads-service";

const short = z.string().max(200).optional();

const startSchema = z.object({
  draftToken: z.string().min(24).max(128),
  sameFamilyToken: z.string().max(300).optional(),
  altchaPayload: z.string().max(4096),
  website: z.string().max(200).optional(), // honeypot
  admissionsConsent: z.literal(true),
  name: z.string().trim().min(2).max(160),
  phone: z.string().max(40).refine((v) => Boolean(normalisePhone(v))),
  email: z
    .string()
    .trim()
    .max(180)
    .refine((v) => !v || EMAIL_PATTERN.test(v))
    .optional(),
  childName: z.string().trim().min(1).max(120),
  gradeId: z.string().uuid(),
  intakeId: z.string().uuid(),
  referralCode: z.string().max(80).optional(),
  attribution: z
    .object({
      utmSource: short,
      utmMedium: short,
      utmCampaign: short,
      utmContent: short,
      utmTerm: short,
      fbclid: short,
      ttclid: short,
      gclid: short,
      referrerUrl: z.string().max(500).optional(),
      landingPage: z.string().max(500).optional(),
      qrCode: z.string().max(100).optional(),
      eventCode: z.string().max(100).optional(),
      referralCodeParam: z.string().max(100).optional(),
    })
    .optional(),
});

/** Sent from the thank-you panel of an enquiry, whose spam check was already passed. */
const fromEnquirySchema = z.object({
  fromEnquiry: z.literal(true),
  draftToken: z.string().min(24).max(128),
  name: short,
  phone: short,
  email: short,
  childName: short,
  currentSchool: short,
  curriculum: short,
  pathway: short,
});

export async function POST(req: NextRequest) {
  return handlePublic(req, "apply_start", async () => {
    const body = await readJson(req, z.union([fromEnquirySchema, startSchema]));
    if (!body) return fail("Please check the answers and try again.", 400);
    if ("fromEnquiry" in body) return ok(await startApplicationFromEnquiry(body.draftToken, body));

    if (body.website?.trim()) return fail("Please check the answers and try again.", 400);
    if (!(await verifyAltchaPayload(body.altchaPayload))) {
      return fail("Please complete the verification check again.", 400);
    }
    const result = await startApplicationOnWebsite(body);
    await recordLinkedWebsiteSubmission({
      originForm: "MEC Online Student Application (/apply)",
      sourceUrl: body.attribution?.landingPage ?? "/apply",
      submissionType: "student_application",
      applicantName: body.name,
      childName: body.childName,
      email: body.email ?? null,
      phone: body.phone,
      interestedClassOrPosition: body.gradeId,
      message: `Online student application started for ${body.childName}`,
      destinationModule: "applications",
      destinationReference: result.path,
      rawPayload: {
        gradeId: body.gradeId,
        intakeId: body.intakeId,
        formPath: result.path,
      },
    });
    return ok(result);
  });
}
