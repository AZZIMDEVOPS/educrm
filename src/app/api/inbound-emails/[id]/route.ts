import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  attachInboundEmailToFamily,
  dismissInboundEmail,
  DuplicateMatchError,
  promoteInboundEmailToNewEnquiry,
  redactInboundEmailText,
} from "@/server/services/inbound-email-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  // Part 1 #9: Check role FIRST before inspecting or rejecting action
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "admissions_officer"
  ) {
    return NextResponse.json(
      { error: "Your role cannot manage incoming emails." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const action = String(body?.action ?? "");

    if (action === "redact") {
      const updated = await redactInboundEmailText(
        id,
        { redactedBody: String(body?.redactedBody ?? "") },
        user
      );
      return NextResponse.json({ email: updated });
    }

    // All other actions (attach, promote, dismiss) are Super Admin & Head of Admissions only
    if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
      return NextResponse.json(
        { error: "Only Super Admin and Head of Admissions can sort incoming emails." },
        { status: 403 }
      );
    }

    if (action === "attach") {
      const familyId = String(body?.familyId ?? "").trim();
      if (!familyId) {
        return NextResponse.json({ error: "Choose a family to attach this email to." }, { status: 400 });
      }
      const updated = await attachInboundEmailToFamily(id, familyId, user);
      return NextResponse.json({ email: updated });
    }

    if (action === "promote") {
      const updated = await promoteInboundEmailToNewEnquiry(
        id,
        user,
        body?.parentName !== undefined ||
          body?.email !== undefined ||
          body?.phone !== undefined ||
          body?.childName !== undefined ||
          body?.gradeId !== undefined ||
          body?.duplicateResolution !== undefined
          ? {
              parentName: body?.parentName ? String(body.parentName) : undefined,
              email: body?.email ? String(body.email) : null,
              phone: body?.phone ? String(body.phone) : null,
              childName: body?.childName ? String(body.childName) : null,
              gradeId: body?.gradeId ? String(body.gradeId) : null,
              duplicateResolution:
                body?.duplicateResolution === "attach" || body?.duplicateResolution === "separate"
                  ? body.duplicateResolution
                  : null,
              attachFamilyId: body?.attachFamilyId ? String(body.attachFamilyId) : null,
            }
          : undefined
      );
      return NextResponse.json({ email: updated });
    }

    if (action === "dismiss") {
      const updated = await dismissInboundEmail(id, String(body?.reason ?? ""), user);
      return NextResponse.json({ email: updated });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    if (err instanceof DuplicateMatchError) {
      return NextResponse.json(
        { error: err.message, matches: err.matches },
        { status: 409 }
      );
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update inbound email." },
      { status: 400 }
    );
  }
}
