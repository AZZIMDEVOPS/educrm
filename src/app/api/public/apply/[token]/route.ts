import { NextRequest } from "next/server";
import { fail, handlePublic, ok, readJson, saveFormSchema } from "@/server/application-form-http";
import { saveFormAsFamily } from "@/server/services/application-form-service";

export async function PUT(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  return handlePublic(req, "apply_save", async () => {
    const body = await readJson(req, saveFormSchema);
    if (!body) return fail("Invalid request.", 400);
    await saveFormAsFamily((await context.params).token, body.answers);
    return ok();
  });
}
