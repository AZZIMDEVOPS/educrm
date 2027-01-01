import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  signAltchaPass,
  verifyAltchaPass,
  verifyAltchaPayload,
} from "@/server/security/altcha";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  deletePublicDraft,
  hashDraftToken,
  savePublicDraft,
} from "@/server/services/public-enquire-service";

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

const draftPutSchema = z.object({
  draftToken: z.string().min(24).max(128),
  sameFamilyToken: z.string().max(300).optional(),
  altchaPayload: z.string().max(4096).optional(),
  altchaPass: z.string().max(512).optional(),
  website: z.string().max(200).optional(), // honeypot
  admissionsConsent: z.boolean(),
  newsConsent: z.boolean().optional(),
  name: z.string().min(2).max(160),
  phone: z.string().min(6).max(40),
  replyPreference: z.enum(["call", "email"]).optional(),
  email: z.string().max(180).optional(),
  sectionSlug: z.string().max(40).optional(),
  curriculum: z.string().max(40).optional(),
  childName: z.string().max(120).optional(),
  childAgeText: z.string().max(40).optional(),
  currentSchool: z.string().max(160).optional(),
  gradeValue: z.string().max(80).optional(),
  intakeValue: z.string().max(80).optional(),
  pathway: z.string().max(80).optional(),
  message: z.string().max(1000).optional(),
  referralCode: z.string().max(80).optional(),
  attribution: attributionSchema,
});

const draftDeleteSchema = z.object({
  draftToken: z.string().min(24).max(128),
});

export async function PUT(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("draft", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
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

  const parsed = draftPutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Check your details and try again." },
      { status: 400 }
    );
  }

  // Honeypot trap: silently accept without writing any records
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    return NextResponse.json({ saved: true });
  }

  const tokenHash = hashDraftToken(parsed.data.draftToken);
  let altchaPass = parsed.data.altchaPass;

  // Require ALTCHA verification before the first draft save (or valid existing pass)
  const hasValidPass = verifyAltchaPass(altchaPass, tokenHash);
  if (!hasValidPass) {
    const ok = await verifyAltchaPayload(parsed.data.altchaPayload ?? "");
    if (!ok) {
      return NextResponse.json(
        { error: "Please complete the verification check first." },
        { status: 400 }
      );
    }
    altchaPass = signAltchaPass(tokenHash);
  }

  try {
    const result = await savePublicDraft(parsed.data);
    return NextResponse.json({
      saved: result.saved,
      alreadySubmitted: result.alreadySubmitted ?? false,
      altchaPass,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not save your details.";
    const status = msg.includes("consent") || msg.includes("phone") || msg.includes("name") || msg.includes("email")
      ? 400
      : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function DELETE(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("draft", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests." },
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

  const parsed = draftDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid draft token." }, { status: 400 });
  }

  try {
    const res = await deletePublicDraft(parsed.data.draftToken);
    if (res.reason === "locked") {
      return NextResponse.json(
        { deleted: false, locked: true },
        { status: 409 }
      );
    }
    return NextResponse.json({ deleted: res.deleted });
  } catch {
    return NextResponse.json({ error: "Could not remove draft." }, { status: 500 });
  }
}
