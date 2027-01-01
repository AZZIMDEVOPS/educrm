import { NextRequest } from "next/server";
import { fail, handleStaff, ok, readJson, saveFormSchema } from "@/server/application-form-http";
import { getAnswersForStaff, saveFormAsStaff } from "@/server/services/application-form-service";

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, context: Context) {
  return handleStaff(async (user) => ok(await getAnswersForStaff((await context.params).id, user)));
}

export async function PUT(req: NextRequest, context: Context) {
  return handleStaff(async (user) => {
    const body = await readJson(req, saveFormSchema);
    if (!body) return fail("Invalid request.", 400);
    await saveFormAsStaff((await context.params).id, body.answers, user);
    return ok();
  });
}
