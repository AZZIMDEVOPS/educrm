import { NextRequest } from "next/server";
import { z } from "zod";
import { hasCapability } from "@/server/auth/rbac";
import { fail, handleStaff, ok, readJson } from "@/server/application-form-http";
import { getFieldRules, saveFieldRules } from "@/server/services/application-form-service";

export async function GET() {
  return handleStaff(async (user) => {
    if (
      !hasCapability(user.role, "settings.pipeline_templates_sla") &&
      !hasCapability(user.role, "settings.users_and_system")
    ) {
      return fail("Forbidden", 403);
    }
    return ok({ rules: await getFieldRules() });
  });
}

export async function PUT(req: NextRequest) {
  return handleStaff(async (user) => {
    const body = await readJson(req, z.object({ rules: z.record(z.string(), z.unknown()) }));
    if (!body) return fail("Invalid request.", 400);
    return ok({ rules: await saveFieldRules(body.rules, user) });
  });
}
