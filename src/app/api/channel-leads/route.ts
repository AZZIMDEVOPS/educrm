import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  CHANNEL_CONFIGS,
  CHANNEL_LEAD_TYPES,
  CHANNEL_SLUGS,
  CHANNEL_TYPE_TO_SLUG,
  type ChannelSlug,
} from "@/lib/channel-leads-constants";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  captureChannelLead,
  ChannelLeadError,
  getChannelLeadsDashboard,
} from "@/server/services/channel-leads-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const rawChannel = sp.get("channel") ?? "activations";
  const channelSlug = (CHANNEL_SLUGS as readonly string[]).includes(rawChannel)
    ? (rawChannel as ChannelSlug)
    : "activations";

  try {
    const data = await getChannelLeadsDashboard(user, channelSlug, {
      q: sp.get("q") ?? "",
      section: sp.get("section") ?? "all",
      status: sp.get("status") ?? "all",
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/channel-leads error:", err);
    return NextResponse.json({ error: "Failed to load leads." }, { status: 500 });
  }
}

const createSchema = z.object({
  channelType: z.enum(CHANNEL_LEAD_TYPES),
  parentName: z.string().trim().min(2, "Enter parent or guardian name.").max(160),
  phone: z.string().trim().min(7, "Enter a valid phone number.").max(40),
  email: z.string().max(180).optional().nullable(),
  childName: z.string().max(120).optional().nullable(),
  sectionId: z.string().uuid().optional().nullable(),
  sectionHint: z.string().max(100).optional().nullable(),
  gradeId: z.string().uuid().optional().nullable(),
  intakeId: z.string().uuid().optional().nullable(),
  sourceDetail: z.string().max(180).optional().nullable(),
  handledByName: z.string().max(120).optional().nullable(),
  capturedAt: z.string().max(60).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const raw = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check required fields." },
        { status: 400 }
      );
    }

    const created = await captureChannelLead(parsed.data, user);
    const slug = CHANNEL_TYPE_TO_SLUG[parsed.data.channelType];
    const dashboard = await getChannelLeadsDashboard(user, slug);
    return NextResponse.json(
      { ok: true, created, channelTitle: CHANNEL_CONFIGS[slug].title, data: dashboard },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof ChannelLeadError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("POST /api/channel-leads error:", err);
    return NextResponse.json({ error: "Could not save lead." }, { status: 500 });
  }
}
