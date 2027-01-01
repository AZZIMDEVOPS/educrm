import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { setCurrentDocument } from "@/server/services/document-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export async function PATCH(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: documentId } = await context.params;

  try {
    const res = await setCurrentDocument({ documentId, actor: user });
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not update current document." }, { status: 400 });
  }
}
