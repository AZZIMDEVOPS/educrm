import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { updateDataRequest } from "@/server/services/data-request-service";
import { dataRequestErrorResponse } from "../errors";

const idSchema = z.string().uuid("Data request not found.");

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("confirm_identity"),
    note: z.string().trim().min(3, "Write how you checked who is asking.").max(500),
  }),
  z.object({
    action: z.literal("link_family"),
    familyId: z.string().uuid(),
    guardianId: z.string().uuid().nullish(),
  }),
  z.object({ action: z.literal("assign"), ownerId: z.string().uuid("Choose who will handle it.") }),
  z.object({
    action: z.literal("close"),
    status: z.enum(["completed", "rejected"]),
    outcome: z.string().trim().min(5, "Write what was done and what the parent was told.").max(2000),
  }),
  z.object({ action: z.literal("reopen") }),
]);

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiPermission("dpa.manage");
    const id = idSchema.parse((await context.params).id);
    await updateDataRequest(id, schema.parse(await request.json()), actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return dataRequestErrorResponse(err, "Could not save the change.");
  }
}
