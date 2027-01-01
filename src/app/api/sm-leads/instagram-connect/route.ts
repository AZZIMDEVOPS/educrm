import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  connectSocialPage,
  disconnectSocialPage,
  discoverMetaInstagramAccounts,
  listSocialConnections,
} from "@/server/services/social-connection-service";
import { syncSocialFeeds } from "@/server/services/social-feed-service";
import { getSmLeadsDashboard } from "@/server/services/sm-leads-service";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("discover"),
    token: z.string().trim().min(10, "Paste your Meta Page or User access token."),
  }),
  z.object({
    action: z.literal("connect"),
    instagramAccountId: z.string().trim().regex(/^\d{5,25}$/, "Instagram Business Account ID must be numeric."),
    token: z.string().trim().min(10, "Enter a Meta Page access token.").optional(),
    facebookPageId: z.string().trim().optional().or(z.literal("")),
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

  const connections = await listSocialConnections();
  const ig = connections.find((c) => c.platform === "instagram");
  const fb = connections.find((c) => c.platform === "facebook");
  const appUrl = (
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://educrm-snowy.vercel.app"
  ).replace(/\/+$/, "");

  return NextResponse.json({
    instagramUrl: "https://www.instagram.com/moieducentre/",
    handle: "@moieducentre",
    bioCaptureUrl: `${appUrl}/ig`,
    webhookCallbackUrl: `${appUrl}/api/webhooks/social`,
    webhookSecretConfigured: Boolean(process.env.SOCIAL_WEBHOOK_SECRET?.trim()),
    metaAppSecretConfigured: Boolean(process.env.META_APP_SECRET?.trim()),
    canConfigure:
      user.role === "super_admin" ||
      user.role === "head_of_admissions" ||
      user.role === "marketing",
    instagram: ig ?? null,
    facebook: fb ?? null,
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
      { error: "Only Super Admin, Admin, or Communications/ICT Officer can configure Instagram." },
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
      const accounts = await discoverMetaInstagramAccounts(parsed.data.token);
      return NextResponse.json({ ok: true, accounts });
    }

    if (parsed.data.action === "disconnect") {
      await disconnectSocialPage("instagram", user);
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, data });
    }

    // If a linked Facebook Page ID + token was supplied, connect Facebook first so Instagram DMs work too
    if (parsed.data.facebookPageId && /^\d{5,25}$/.test(parsed.data.facebookPageId) && parsed.data.token) {
      await connectSocialPage(
        "facebook",
        { accountId: parsed.data.facebookPageId, token: parsed.data.token },
        user
      );
    }

    const connected = await connectSocialPage(
      "instagram",
      { accountId: parsed.data.instagramAccountId, token: parsed.data.token },
      user
    );

    const syncResult = await syncSocialFeeds().catch(() => null);
    const data = await getSmLeadsDashboard(user);
    return NextResponse.json({ ok: true, connected, syncResult, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not connect Instagram.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
