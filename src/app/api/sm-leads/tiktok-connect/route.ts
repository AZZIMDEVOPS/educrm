import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { getSmLeadsDashboard } from "@/server/services/sm-leads-service";
import {
  connectTikTokAccount,
  disconnectTikTokAccount,
  discoverTikTokAdvertisers,
  getTikTokConnectionView,
  MEC_TIKTOK_HANDLE,
  MEC_TIKTOK_URL,
  resolveTikTokSigningSecret,
  syncTikTokLeadGeneration,
  TIKTOK_ADS_MANAGER_URL,
  TIKTOK_BUSINESS_CENTER_URL,
} from "@/server/services/tiktok-leads-service";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("discover"),
    accessToken: z.string().trim().min(10, "Paste your TikTok Marketing API Access Token."),
    appId: z.string().trim().optional(),
    appSecret: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("connect"),
    advertiserId: z.string().trim().optional(),
    accessToken: z.string().trim().optional(),
    appId: z.string().trim().optional(),
    appSecret: z.string().trim().optional(),
    pageName: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("sync"),
  }),
  z.object({
    action: z.literal("disconnect"),
  }),
]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "marketing" &&
    user.role !== "admissions_officer" &&
    user.role !== "leadership"
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [connection, secret] = await Promise.all([
    getTikTokConnectionView(),
    resolveTikTokSigningSecret(),
  ]);

  const appUrl = (
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://educrm-snowy.vercel.app"
  ).replace(/\/+$/, "");

  return NextResponse.json({
    tiktokHandle: MEC_TIKTOK_HANDLE,
    tiktokUrl: MEC_TIKTOK_URL,
    adsManagerUrl: TIKTOK_ADS_MANAGER_URL,
    businessCenterUrl: TIKTOK_BUSINESS_CENTER_URL,
    bioCaptureUrl: `${appUrl}/tiktok`,
    webhookCallbackUrl: `${appUrl}/api/webhooks/tiktok`,
    signingSecretConfigured: Boolean(secret),
    canConfigure:
      user.role === "super_admin" ||
      user.role === "head_of_admissions" ||
      user.role === "marketing",
    tiktok: connection,
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "marketing"
  ) {
    return NextResponse.json(
      { error: "Only Super Admin, Admin, or Communications/ICT Officer can configure TikTok." },
      { status: 403 }
    );
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 }
    );
  }

  try {
    if (parsed.data.action === "discover") {
      const advertisers = await discoverTikTokAdvertisers(parsed.data);
      return NextResponse.json({ ok: true, advertisers });
    }

    if (parsed.data.action === "disconnect") {
      const connection = await disconnectTikTokAccount(user);
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, connection, data });
    }

    if (parsed.data.action === "sync") {
      const syncResult = await syncTikTokLeadGeneration();
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, syncResult, data });
    }

    const connection = await connectTikTokAccount(parsed.data, user);
    const syncResult = await syncTikTokLeadGeneration().catch(() => null);
    const data = await getSmLeadsDashboard(user);
    return NextResponse.json({ ok: true, connection, syncResult, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not connect TikTok.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
