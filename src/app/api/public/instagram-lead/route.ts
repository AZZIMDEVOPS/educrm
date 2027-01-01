import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { grades, sections } from "@/db/schema";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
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

    const grouped = sectionRows.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      grades: gradeRows
        .filter((g) => g.sectionId === s.id)
        .map((g) => ({ id: g.id, name: g.name })),
    }));

    return NextResponse.json({
      handle: "@moieducentre",
      instagramUrl: "https://www.instagram.com/moieducentre/",
      sections: grouped,
    });
  } catch (err) {
    console.error("GET /api/public/instagram-lead error:", err);
    return NextResponse.json({ error: "Could not load school levels." }, { status: 500 });
  }
}

const igLeadSchema = z.object({
  fullName: z.string().trim().min(2, "Please enter your full name.").max(160),
  phone: z.string().trim().min(9, "Please enter a valid phone number.").max(40),
  email: z.string().trim().email("Enter a valid email address.").optional().or(z.literal("")),
  instagramHandle: z.string().trim().max(80).optional().or(z.literal("")),
  interestedClass: z.string().trim().max(120).optional().or(z.literal("")),
  gradeId: z.string().uuid().optional().or(z.literal("")),
  enquiryMessage: z.string().trim().max(1500).optional().or(z.literal("")),
  campaign: z.string().trim().max(120).optional().or(z.literal("")),
  website: z.string().optional(), // honeypot
});

export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("instagram_bio", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many submissions from your network. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const raw = await req.json().catch(() => null);
  const parsed = igLeadSchema.safeParse(raw);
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
    const cleanHandle = parsed.data.instagramHandle
      ? `@${parsed.data.instagramHandle.replace(/^@+/, "")}`
      : null;
    const campaignTag = parsed.data.campaign?.trim()
      ? `@moieducentre · ${parsed.data.campaign.trim()}`
      : "@moieducentre · Instagram Bio";

    const msgParts = [
      cleanHandle ? `Instagram Handle: ${cleanHandle}` : null,
      parsed.data.enquiryMessage?.trim() || "Enquiry submitted via @moieducentre Instagram link.",
    ].filter(Boolean);

    const created = await captureSmLead({
      platform: "instagram",
      campaignOrAccount: campaignTag,
      fullName: parsed.data.fullName,
      phone: parsed.data.phone,
      email: parsed.data.email || null,
      interestedClass: parsed.data.interestedClass || null,
      gradeId: parsed.data.gradeId || null,
      enquiryMessage: msgParts.join("\n"),
      sourceUrl: "https://www.instagram.com/moieducentre/",
      rawPayload: {
        source: "instagram_bio_link",
        handle: cleanHandle,
        campaign: parsed.data.campaign || null,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        leadCode: created.leadCode,
        message:
          "Thank you! Your Instagram admissions enquiry has been received. Our admissions team will reach out shortly.",
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/public/instagram-lead error:", err);
    return NextResponse.json(
      { error: "Could not submit your enquiry right now. Please try again." },
      { status: 500 }
    );
  }
}
