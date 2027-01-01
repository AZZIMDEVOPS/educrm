import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isSocialPlatform } from "@/lib/social";
import { requireApiPermission } from "@/server/auth/session";
import {
  addSocialItemByHand,
  getSocialFeed,
  type SocialFeedTab,
  syncSocialFeeds,
} from "@/server/services/social-feed-service";
import { socialErrorResponse } from "./errors";

const TABS: readonly string[] = ["needs_review", "in_pipeline", "not_lead", "all"];

export async function GET(req: NextRequest) {
  try {
    const actor = await requireApiPermission("lead.assign");
    const sp = req.nextUrl.searchParams;
    const tab = sp.get("tab") ?? "";
    const platform = sp.get("platform");
    const feed = await getSocialFeed(
      {
        tab: (TABS.includes(tab) ? tab : "needs_review") as SocialFeedTab,
        platform: isSocialPlatform(platform) ? platform : null,
        limit: Number(sp.get("limit")) || undefined,
      },
      actor
    );
    return NextResponse.json(feed);
  } catch (err) {
    return socialErrorResponse(err, "Could not load the social feed.");
  }
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check_now") }),
  z.object({
    action: z.literal("add"),
    platform: z.string(),
    kind: z.string(),
    authorName: z.string().max(120, "That name is too long."),
    text: z.string(),
    link: z.string().max(1000).nullish(),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("lead.assign");
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request." },
        { status: 400 }
      );
    }
    if (parsed.data.action === "check_now") {
      return NextResponse.json({ result: await syncSocialFeeds() });
    }
    const { outcome, item } = await addSocialItemByHand(parsed.data, actor);
    return NextResponse.json(
      { outcome, score: item.score, familyId: item.familyId, reviewNote: item.reviewNote },
      { status: 201 }
    );
  } catch (err) {
    return socialErrorResponse(err, "Could not do that.");
  }
}
