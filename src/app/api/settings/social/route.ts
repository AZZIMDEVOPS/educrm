import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { CONNECTABLE_PLATFORMS } from "@/lib/social";
import { requireApiPermission } from "@/server/auth/session";
import {
  connectSocialPage,
  disconnectSocialPage,
  getSocialRules,
  listSocialConnections,
  saveSocialRules,
} from "@/server/services/social-connection-service";
import { socialErrorResponse } from "../../social/errors";

const secret = z.string().max(4000).optional();

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("connect"),
    platform: z.enum(CONNECTABLE_PLATFORMS),
    accountId: z.string().max(100),
    token: secret,
    refreshToken: secret,
    clientId: z.string().max(200).optional(),
    clientSecret: secret,
  }),
  z.object({ action: z.literal("disconnect"), platform: z.enum(CONNECTABLE_PLATFORMS) }),
  z.object({ action: z.literal("rules"), autoAdd: z.boolean(), leadScore: z.number().int() }),
]);

const settings = async () => ({
  connections: await listSocialConnections(),
  rules: await getSocialRules(),
});

export async function GET() {
  try {
    await requireApiPermission("settings.users_and_system");
    return NextResponse.json(await settings());
  } catch (err) {
    return socialErrorResponse(err, "Could not load the social media settings.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid settings." },
        { status: 400 }
      );
    }
    const body = parsed.data;
    if (body.action === "connect") await connectSocialPage(body.platform, body, actor);
    else if (body.action === "disconnect") await disconnectSocialPage(body.platform, actor);
    else await saveSocialRules(body, actor);
    return NextResponse.json(await settings());
  } catch (err) {
    return socialErrorResponse(err, "Could not save the social media settings.");
  }
}
