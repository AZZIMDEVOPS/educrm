import { NextRequest } from "next/server";
import { handleStaff, ok } from "@/server/application-form-http";
import { getReligionHealthForStaff } from "@/server/services/application-form-service";

export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return handleStaff(async (user) =>
    ok(await getReligionHealthForStaff((await context.params).id, user))
  );
}
