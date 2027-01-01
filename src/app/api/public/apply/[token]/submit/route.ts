import { NextRequest } from "next/server";
import { fail, handlePublic, ok, readJson, submitFormSchema } from "@/server/application-form-http";
import { submitFormAsFamily } from "@/server/services/application-form-service";

export async function POST(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  return handlePublic(req, "apply_save", async () => {
    const body = await readJson(req, submitFormSchema);
    if (!body) return fail("Invalid request.", 400);
    return ok(await submitFormAsFamily((await context.params).token, body));
  });
}
