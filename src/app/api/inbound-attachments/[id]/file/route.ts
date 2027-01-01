import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { getInboundAttachmentFile } from "@/server/services/inbound-attachment-service";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  // Role check FIRST before looking up file
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "admissions_officer"
  ) {
    return NextResponse.json(
      { error: "Your role cannot view or download email attachments." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const download = req.nextUrl.searchParams.get("download") === "1";
    const disposition = download ? "attachment" : "inline";
    const file = await getInboundAttachmentFile(id, user, disposition);

    const safeFilename = file.filename.replace(/["\r\n]/g, "_");
    return new NextResponse(new Uint8Array(file.buffer), {
      status: 200,
      headers: {
        "Content-Type": file.mimeType,
        "Content-Disposition": `${disposition}; filename="${safeFilename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("GET /api/inbound-attachments/[id]/file error:", err);
    return NextResponse.json({ error: "Could not read attachment." }, { status: 500 });
  }
}
