import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  setTemplateApprovalStatus,
  updateTemplateVersion,
} from "@/server/services/template-service";
import { safeTextSchema } from "@/lib/validation";

const patchTemplateSchema = z.union([
  z.object({
    approvalStatus: z.enum(["awaiting_approval", "approved", "archived"]),
  }),
  z.object({
    approvalStatus: z.undefined().optional(),
    name: safeTextSchema("Template name", 2, 140).optional(),
    category: z.enum(["service", "marketing"]).optional(),
    subject: safeTextSchema("Subject", 2, 240),
    body: safeTextSchema("Message body", 2, 8000),
  }),
]);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) {
      return NextResponse.json({ error: "Invalid template ID." }, { status: 400 });
    }

    const raw = await req.json().catch(() => null);
    const parsed = patchTemplateSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid template update." },
        { status: 400 }
      );
    }

    if ("approvalStatus" in parsed.data && parsed.data.approvalStatus) {
      const updated = await setTemplateApprovalStatus(id, parsed.data.approvalStatus, user);
      return NextResponse.json({ template: updated });
    }

    const updated = await updateTemplateVersion(
      id,
      {
        name: "name" in parsed.data ? parsed.data.name : undefined,
        category: "category" in parsed.data ? parsed.data.category : undefined,
        subject: "subject" in parsed.data ? parsed.data.subject : "",
        body: "body" in parsed.data ? parsed.data.body : "",
      },
      user
    );
    return NextResponse.json({ template: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update template." },
      { status: 400 }
    );
  }
}
