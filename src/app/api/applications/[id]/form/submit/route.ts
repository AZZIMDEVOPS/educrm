import { NextRequest } from "next/server";
import { fail, handleStaff, ok, readJson, submitFormSchema } from "@/server/application-form-http";
import { submitFormAsStaff } from "@/server/services/application-form-service";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return handleStaff(async (user) => {
    const body = await readJson(req, submitFormSchema);
    if (!body) return fail("Invalid request.", 400);
    return ok(await submitFormAsStaff((await context.params).id, body, user));
  });
}
