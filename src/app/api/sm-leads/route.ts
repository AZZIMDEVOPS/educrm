import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  canManageSmLeads,
  captureSmLead,
  getSmLeadsDashboard,
  SmLeadValidationError,
} from "@/server/services/sm-leads-service";
import { syncSocialFeeds } from "@/server/services/social-feed-service";
import { syncLinkedInLeadFormResponses } from "@/server/services/linkedin-leads-service";
import { syncTikTokLeadGeneration } from "@/server/services/tiktok-leads-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const sp = req.nextUrl.searchParams;
    const data = await getSmLeadsDashboard(user, {
      status: sp.get("status") ?? "all",
      platform: sp.get("platform") ?? "all",
      assignedTo: sp.get("assignedTo") ?? "all",
      q: sp.get("q") ?? "",
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/sm-leads error:", err);
    return NextResponse.json({ error: "Failed to load SM Leads." }, { status: 500 });
  }
}

const createSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync_connected") }),
  z.object({
    action: z.literal("capture"),
    platform: z.string().min(2).max(40),
    campaignOrAccount: z.string().max(180).optional(),
    fullName: z.string().trim().min(2, "Enter the lead's full name.").max(160),
    phone: z.string().max(40).optional().nullable(),
    email: z.string().max(180).optional().nullable(),
    interestedClass: z.string().max(120).optional().nullable(),
    gradeId: z.string().uuid().optional().nullable(),
    intakeId: z.string().uuid().optional().nullable(),
    enquiryMessage: z.string().max(2000).optional(),
    sourceUrl: z.string().max(600).optional().nullable(),
    assignedTo: z.string().uuid().optional().nullable(),
  }),
]);

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canManageSmLeads(user.role)) {
    return NextResponse.json(
      { error: "You do not have permission to capture or sync SM Leads." },
      { status: 403 }
    );
  }

  try {
    const raw = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request." },
        { status: 400 }
      );
    }

    if (parsed.data.action === "sync_connected") {
      const syncResult = await syncSocialFeeds().catch(() => null);
      const linkedInSync = await syncLinkedInLeadFormResponses().catch(() => null);
      const tiktokSync = await syncTikTokLeadGeneration().catch(() => null);
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, syncResult, linkedInSync, tiktokSync, data });
    }

    const created = await captureSmLead(parsed.data, user);
    const data = await getSmLeadsDashboard(user);
    return NextResponse.json({ ok: true, created, data }, { status: 201 });
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("POST /api/sm-leads error:", err);
    return NextResponse.json({ error: "Could not save social media lead." }, { status: 500 });
  }
}
