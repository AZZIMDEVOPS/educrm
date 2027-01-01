import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  addSocialItemToFamily,
  addSocialItemToPipeline,
  dismissSocialItem,
  markSocialItemReplied,
} from "@/server/services/social-feed-service";
import { socialErrorResponse } from "../errors";

const optionalText = z.string().trim().max(200).nullish();

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add_to_pipeline"),
    parentName: optionalText,
    phone: optionalText,
    email: optionalText,
    childName: optionalText,
    gradeId: z.string().uuid().nullish(),
    duplicateResolution: z.enum(["attach", "separate"]).nullish(),
    attachFamilyId: z.string().uuid().nullish(),
  }),
  z.object({ action: z.literal("add_to_family"), familyId: z.string().uuid() }),
  z.object({ action: z.literal("dismiss") }),
  z.object({ action: z.literal("replied") }),
]);

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    // The service checks each action: sorting is for admins, replying for whoever has the family
    const actor = await requireApiPermission("pipeline.view");
    const { id } = await context.params;
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success || !z.string().uuid().safeParse(id).success) {
      return NextResponse.json(
        { error: parsed.error?.issues[0]?.message ?? "Invalid request." },
        { status: 400 }
      );
    }
    const body = parsed.data;
    const item =
      body.action === "add_to_pipeline"
        ? await addSocialItemToPipeline(id, body, actor)
        : body.action === "add_to_family"
          ? await addSocialItemToFamily(id, body.familyId, actor)
          : body.action === "dismiss"
            ? await dismissSocialItem(id, actor)
            : await markSocialItemReplied(id, actor);
    return NextResponse.json({ status: item.status, familyId: item.familyId });
  } catch (err) {
    return socialErrorResponse(err, "Could not do that.");
  }
}
