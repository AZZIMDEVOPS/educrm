import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { grades, sections } from "@/db/schema";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import { captureSmLead, SmLeadValidationError } from "@/server/services/sm-leads-service";
import { MEC_TIKTOK_HANDLE, MEC_TIKTOK_URL } from "@/server/services/tiktok-leads-service";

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
      tiktokHandle: MEC_TIKTOK_HANDLE,
      tiktokUrl: MEC_TIKTOK_URL,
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
    console.error("GET /api/public/tiktok-lead error:", err);
    return NextResponse.json({ error: "Could not load school levels." }, { status: 500 });
  }
}

const tiktokLeadSchema = z.object({
  fullName: z.string().trim().min(2, "Please enter your full name.").max(160),
  phone: z.string().trim().min(9, "Please enter a valid phone number.").max(40),
  email: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  tiktokHandle: z.string().trim().max(80).optional().or(z.literal("")),
  enquiryTopic: z.string().trim().max(80).optional().or(z.literal("")),
  interestedClass: z.string().trim().max(120).optional().or(z.literal("")),
  gradeId: z.string().uuid().optional().or(z.literal("")),
  enquiryMessage: z.string().trim().max(1500).optional().or(z.literal("")),
  campaign: z.string().trim().max(120).optional().or(z.literal("")),
  website: z.string().optional(), // honeypot
});

export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("tiktok_bio", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many submissions from your network. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const raw = await req.json().catch(() => null);
  const parsed = tiktokLeadSchema.safeParse(raw);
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
    const cleanHandle = parsed.data.tiktokHandle?.trim()
      ? parsed.data.tiktokHandle.trim().startsWith("@")
        ? parsed.data.tiktokHandle.trim()
        : `@${parsed.data.tiktokHandle.trim()}`
      : null;

    const campaignTag = parsed.data.campaign?.trim()
      ? `${MEC_TIKTOK_HANDLE} · TikTok (${parsed.data.campaign.trim()})`
      : `${MEC_TIKTOK_HANDLE} · TikTok Bio`;

    const msgParts = [
      parsed.data.enquiryTopic?.trim() ? `Topic: ${parsed.data.enquiryTopic.trim()}` : null,
      cleanHandle ? `TikTok Handle: ${cleanHandle}` : null,
      parsed.data.enquiryMessage?.trim() || "Admissions enquiry submitted via Moi Educational Centre TikTok link.",
    ].filter(Boolean);

    const created = await captureSmLead({
      platform: "tiktok",
      campaignOrAccount: campaignTag,
      fullName: parsed.data.fullName,
      phone: parsed.data.phone,
      email: parsed.data.email || null,
      interestedClass: parsed.data.interestedClass || null,
      gradeId: parsed.data.gradeId || null,
      enquiryMessage: msgParts.join("\n"),
      sourceUrl: cleanHandle ? `https://www.tiktok.com/${cleanHandle}` : MEC_TIKTOK_URL,
      rawPayload: {
        source: "tiktok_bio_link",
        tiktokHandle: cleanHandle,
        enquiryTopic: parsed.data.enquiryTopic || null,
        campaign: parsed.data.campaign || null,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        leadCode: created.leadCode,
        message:
          "Thank you! Your TikTok enquiry has been received. Our admissions team will reach out shortly.",
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/public/tiktok-lead error:", err);
    return NextResponse.json(
      { error: "Could not submit your enquiry right now. Please try again." },
      { status: 500 }
    );
  }
}
