import { NextRequest } from "next/server";
import { z } from "zod";
import { fail, handleStaff, ok, readJson } from "@/server/application-form-http";
import {
  copyLinkAsStaff,
  emailLinkAsStaff,
  turnOffLinkAsStaff,
} from "@/server/services/application-form-service";

type Context = { params: Promise<{ id: string }> };

const linkSchema = z.object({ action: z.enum(["copy", "email"]) });

export async function POST(req: NextRequest, context: Context) {
  return handleStaff(async (user) => {
    const body = await readJson(req, linkSchema);
    if (!body) return fail("Invalid request.", 400);
    const { id } = await context.params;
    return ok(
      body.action === "copy" ? await copyLinkAsStaff(id, user) : await emailLinkAsStaff(id, user)
    );
  });
}

export async function DELETE(_req: NextRequest, context: Context) {
  return handleStaff(async (user) => {
    await turnOffLinkAsStaff((await context.params).id, user);
    return ok();
  });
}
