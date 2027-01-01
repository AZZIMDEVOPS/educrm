import { NextRequest } from "next/server";
import { handlePublic, ok } from "@/server/application-form-http";
import { getSiblingToken } from "@/server/services/application-form-service";

export async function POST(req: NextRequest, context: { params: Promise<{ token: string }> }) {
  return handlePublic(req, "apply_start", async () =>
    ok({ sameFamilyToken: await getSiblingToken((await context.params).token) })
  );
}
