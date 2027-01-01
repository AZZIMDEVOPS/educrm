import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  verifyAltchaPass,
  verifyAltchaPayload,
} from "@/server/security/altcha";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  hashDraftToken,
  submitPublicEnquiry,
} from "@/server/services/public-enquire-service";
import { recordLinkedWebsiteSubmission } from "@/server/services/website-leads-service";
import { recordQrChannelLeadFromPublic } from "@/server/services/channel-leads-service";

const attributionSchema = z
  .object({
    utmSource: z.string().max(160).optional(),
    utmMedium: z.string().max(160).optional(),
    utmCampaign: z.string().max(200).optional(),
    utmContent: z.string().max(200).optional(),
    utmTerm: z.string().max(200).optional(),
    fbclid: z.string().max(200).optional(),
    ttclid: z.string().max(200).optional(),
    gclid: z.string().max(200).optional(),
    referrerUrl: z.string().max(500).optional(),
    landingPage: z.string().max(500).optional(),
    qrCode: z.string().max(100).optional(),
    eventCode: z.string().max(100).optional(),
    referralCodeParam: z.string().max(100).optional(),
  })
  .optional();

const submitSchema = z.object({
  draftToken: z.string().min(24).max(128),
  sameFamilyToken: z.string().max(300).optional(),
  altchaPayload: z.string().max(4096).optional(),
  altchaPass: z.string().max(512).optional(),
  website: z.string().max(200).optional(), // honeypot
  admissionsConsent: z.boolean(),
  newsConsent: z.boolean().optional(),
  name: z.string().min(2).max(160),
  phone: z.string().min(6).max(40),
  replyPreference: z.enum(["call", "email"]).default("call"),
  email: z.string().max(180).optional(),
  sectionSlug: z.string().min(1).max(40),
  curriculum: z.string().max(40).optional(),
  childName: z.string().max(120).optional(),
  childAgeText: z.string().max(40).optional(),
  currentSchool: z.string().max(160).optional(),
  gradeValue: z.string().min(1).max(80),
  intakeValue: z.string().min(1).max(80),
  pathway: z.string().max(80).optional(),
  message: z.string().max(1000).optional(),
  referralCode: z.string().max(80).optional(),
  attribution: attributionSchema,
});

export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("submit", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many enquiries sent from this connection. Please call admissions or try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
      }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const parsed = submitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please check the required fields and try again." },
      { status: 400 }
    );
  }

  // Honeypot trap: silently return generic response without writing any records
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    return NextResponse.json({
      reference: "MEC-SUBMITTED",
      sameFamilyToken: "",
    });
  }

  const tokenHash = hashDraftToken(parsed.data.draftToken);
  const hasValidPass = verifyAltchaPass(parsed.data.altchaPass, tokenHash);
  if (!hasValidPass) {
    const ok = await verifyAltchaPayload(parsed.data.altchaPayload ?? "");
    if (!ok) {
      return NextResponse.json(
        { error: "Please complete the verification check before sending." },
        { status: 400 }
      );
    }
  }

  try {
    const result = await submitPublicEnquiry(parsed.data);
    await recordLinkedWebsiteSubmission({
      originForm: "MEC Online Admissions Enquiry (/enquire)",
      sourceUrl: parsed.data.attribution?.landingPage ?? "/enquire",
      submissionType: "general_enquiry",
      applicantName: parsed.data.name,
      childName: parsed.data.childName ?? null,
      email: parsed.data.email ?? null,
      phone: parsed.data.phone,
      interestedClassOrPosition: parsed.data.gradeValue,
      message: parsed.data.message ?? "",
      destinationModule: "inquiries",
      destinationReference: result.reference,
      rawPayload: {
        sectionSlug: parsed.data.sectionSlug,
        curriculum: parsed.data.curriculum,
        intakeValue: parsed.data.intakeValue,
        pathway: parsed.data.pathway,
        reference: result.reference,
      },
    });
    const qrOrPromo =
      parsed.data.attribution?.qrCode?.trim() ||
      parsed.data.referralCode?.trim() ||
      parsed.data.attribution?.referralCodeParam?.trim() ||
      "";
    if (qrOrPromo) {
      await recordQrChannelLeadFromPublic({
        parentName: parsed.data.name,
        phone: parsed.data.phone,
        email: parsed.data.email ?? null,
        childName: parsed.data.childName ?? null,
        gradeLabel: parsed.data.gradeValue,
        qrOrPromoCode: qrOrPromo,
        reference: result.reference,
        notes: parsed.data.message ?? "",
      });
    }
    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "We could not send your enquiry.";
    const isClientErr =
      msg.includes("consent") ||
      msg.includes("Tick") ||
      msg.includes("Choose") ||
      msg.includes("Enter") ||
      msg.includes("phone") ||
      msg.includes("email");
    return NextResponse.json({ error: msg }, { status: isClientErr ? 400 : 500 });
  }
}
