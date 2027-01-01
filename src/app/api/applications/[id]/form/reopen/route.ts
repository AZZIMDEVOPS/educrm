import { NextRequest } from "next/server";
import { handleStaff, ok } from "@/server/application-form-http";
import { reopenFormAsStaff } from "@/server/services/application-form-service";

export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return handleStaff(async (user) => {
    await reopenFormAsStaff((await context.params).id, user);
    return ok();
  });
}
