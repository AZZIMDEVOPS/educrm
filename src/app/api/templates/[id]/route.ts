import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  setTemplateApprovalStatus,
  updateTemplateVersion,
  type TemplateApprovalStatus,
} from "@/server/services/template-service";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const { id } = await context.params;
    const body = await req.json();

    if (body.approvalStatus) {
      const status = String(body.approvalStatus) as TemplateApprovalStatus;
      if (status !== "awaiting_approval" && status !== "approved" && status !== "archived") {
        return NextResponse.json({ error: "Invalid approval status." }, { status: 400 });
      }
      const updated = await setTemplateApprovalStatus(id, status, user);
      return NextResponse.json({ template: updated });
    }

    const updated = await updateTemplateVersion(
      id,
      {
        name: body.name ? String(body.name) : undefined,
        category: body.category === "marketing" ? "marketing" : body.category === "service" ? "service" : undefined,
        subject: String(body.subject ?? ""),
        body: String(body.body ?? ""),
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
