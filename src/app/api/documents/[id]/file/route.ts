import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { readDocumentFile } from "@/server/services/document-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: documentId } = await context.params;
  const download = req.nextUrl.searchParams.get("download") === "1";

  try {
    const { buffer, mimeType, filename } = await readDocumentFile({
      documentId,
      mode: download ? "download" : "view",
      actor: user,
    });

    const disposition = download ? "attachment" : "inline";
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `${disposition}; filename="${filename.replace(/"/g, "")}"`,
        "Cache-Control": "no-store, private",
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
    return NextResponse.json({ error: "Could not read document." }, { status: 500 });
  }
}
