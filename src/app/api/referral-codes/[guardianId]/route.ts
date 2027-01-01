import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { ParentImportError, removeImportedParent } from "@/server/services/parent-import-service";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ guardianId: string }> }
) {
  try {
    const actor = await requireApiPermission("family.view_all");
    const id = z.string().uuid().safeParse((await context.params).guardianId);
    if (!id.success) return NextResponse.json({ error: "Parent not found." }, { status: 404 });
    await removeImportedParent(id.data, actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ParentImportError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error("DELETE /api/referral-codes/[guardianId] error:", err);
    return NextResponse.json({ error: "Could not remove this parent." }, { status: 500 });
  }
}
