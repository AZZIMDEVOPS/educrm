import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { grades, sections } from "@/db/schema";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import { MEC_LINKEDIN_URL } from "@/server/services/linkedin-leads-service";
import { captureSmLead, SmLeadValidationError } from "@/server/services/sm-leads-service";

export async function GET() {
  try {
    const sectionRows = await db
      .select({
        id: sections.id,
        slug: sections.slug,
        name: sections.name,
        sortOrder: sections.sortOrder,
      })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder));

    const gradeRows = await db
      .select({
        id: grades.id,
        name: grades.name,
        sectionId: grades.sectionId,
        sortOrder: grades.sortOrder,
      })
      .from(grades)
      .where(eq(grades.isActive, true))
      .orderBy(asc(grades.sortOrder));

    return NextResponse.json({
      companyName: "Moi Educational Centre",
      linkedinUrl: MEC_LINKEDIN_URL,
      sections: sectionRows.map((s) => ({
        id: s.id,
        slug: s.slug,
        name: s.name,
        grades: gradeRows
          .filter((g) => g.sectionId === s.id)
          .map((g) => ({ id: g.id, name: g.name })),
      })),
    });
  } catch (err) {
    console.error("GET /api/public/linkedin-lead error:", err);
    return NextResponse.json({ error: "Could not load school levels." }, { status: 500 });
  }
}

const linkedinLeadSchema = z.object({
  fullName: z.string().trim().min(2, "Please enter your full name.").max(160),
  phone: z.string().trim().min(9, "Please enter a valid phone number.").max(40),
  email: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  organizationOrRole: z.string().trim().max(140).optional().or(z.literal("")),
  linkedinProfile: z.string().trim().max(260).optional().or(z.literal("")),
  enquiryTopic: z.string().trim().max(80).optional().or(z.literal("")),
  interestedClass: z.string().trim().max(120).optional().or(z.literal("")),
  gradeId: z.string().uuid().optional().or(z.literal("")),
  enquiryMessage: z.string().trim().max(1500).optional().or(z.literal("")),
  campaign: z.string().trim().max(120).optional().or(z.literal("")),
  website: z.string().optional(), // honeypot
});

export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("linkedin_cta", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many submissions from your network. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const raw = await req.json().catch(() => null);
  const parsed = linkedinLeadSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Please check your details and try again." },
      { status: 400 }
    );
  }

  // Silent honeypot success for bots
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    return NextResponse.json({ ok: true, leadCode: "SML-RECEIVED" }, { status: 201 });
  }

  try {
    const campaignTag = parsed.data.campaign?.trim()
      ? `Moi Educational Centre · LinkedIn (${parsed.data.campaign.trim()})`
      : "Moi Educational Centre · LinkedIn Page";

    const msgParts = [
      parsed.data.enquiryTopic?.trim() ? `Topic: ${parsed.data.enquiryTopic.trim()}` : null,
      parsed.data.organizationOrRole?.trim()
        ? `Role / Organisation: ${parsed.data.organizationOrRole.trim()}`
        : null,
      parsed.data.linkedinProfile?.trim()
        ? `LinkedIn Profile: ${parsed.data.linkedinProfile.trim()}`
        : null,
      parsed.data.enquiryMessage?.trim() || "Enquiry submitted via Moi Educational Centre LinkedIn link.",
    ].filter(Boolean);

    const safeProfile =
      parsed.data.linkedinProfile && /^https?:\/\//i.test(parsed.data.linkedinProfile)
        ? parsed.data.linkedinProfile
        : MEC_LINKEDIN_URL;

    const created = await captureSmLead({
      platform: "linkedin",
      campaignOrAccount: campaignTag,
      fullName: parsed.data.fullName,
      phone: parsed.data.phone,
      email: parsed.data.email || null,
      interestedClass: parsed.data.interestedClass || null,
      gradeId: parsed.data.gradeId || null,
      enquiryMessage: msgParts.join("\n"),
      sourceUrl: safeProfile,
      rawPayload: {
        source: "linkedin_company_cta",
        enquiryTopic: parsed.data.enquiryTopic || null,
        organizationOrRole: parsed.data.organizationOrRole || null,
        linkedinProfile: parsed.data.linkedinProfile || null,
        campaign: parsed.data.campaign || null,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        leadCode: created.leadCode,
        message:
          "Thank you! Your LinkedIn enquiry has been received. Our admissions team will reach out shortly.",
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/public/linkedin-lead error:", err);
    return NextResponse.json(
      { error: "Could not submit your enquiry right now. Please try again." },
      { status: 500 }
    );
  }
}
