import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  discardInboundAttachment,
  fileInboundAttachment,
} from "@/server/services/inbound-attachment-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  // Role check FIRST before checking action
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "admissions_officer"
  ) {
    return NextResponse.json(
      { error: "Your role cannot file or discard email attachments." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const action = String(body?.action ?? "");

    if (action === "file") {
      const result = await fileInboundAttachment(
        id,
        {
          applicationId: String(body?.applicationId ?? "").trim(),
          documentTypeId: String(body?.documentTypeId ?? "").trim(),
          noHealthDisciplinaryConfirmed: body?.noHealthDisciplinaryConfirmed === true,
        },
        user
      );
      return NextResponse.json(result);
    }

    if (action === "discard") {
      const attachment = await discardInboundAttachment(id, user);
      return NextResponse.json({ attachment });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update attachment." },
      { status: 400 }
    );
  }
}
