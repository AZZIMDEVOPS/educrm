import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  MAX_DOCUMENT_BYTES,
  uploadApplicationDocument,
} from "@/server/services/document-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import { z } from "zod";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const rl = checkPublicRateLimit("api_upload", getRealClientIp(req));
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Upload rate limit reached. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const { id: familyId } = await context.params;
  if (!z.string().uuid().safeParse(familyId).success) {
    return NextResponse.json({ error: "Invalid family identifier." }, { status: 400 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
  }

  const applicationId = String(formData.get("applicationId") ?? "").trim();
  const documentTypeId = String(formData.get("documentTypeId") ?? "").trim();
  const file = formData.get("file");

  if (
    !z.string().uuid().safeParse(applicationId).success ||
    !z.string().uuid().safeParse(documentTypeId).success
  ) {
    return NextResponse.json(
      { error: "Valid applicationId and documentTypeId are required." },
      { status: 400 }
    );
  }
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Choose a file to upload." }, { status: 400 });
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return NextResponse.json({ error: "Files must be 10 MB or smaller." }, { status: 400 });
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const result = await uploadApplicationDocument({
      familyId,
      applicationId,
      documentTypeId,
      originalFilename: file.name,
      buffer: Buffer.from(arrayBuffer),
      actor: user,
    });
    return NextResponse.json({ document: result }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not upload document.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
