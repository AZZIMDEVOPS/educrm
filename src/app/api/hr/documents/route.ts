import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { HR_DOC_TYPES, type HrDocType } from "@/lib/leads-constants";
import { getSessionUser } from "@/server/auth/session";
import {
  canEditHrRecruitment,
  HrRecruitmentError,
  storeHrCandidateDocument,
} from "@/server/services/hr-recruitment-service";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canEditHrRecruitment(user.role)) {
    return NextResponse.json(
      { error: "Only authorised HR staff can upload candidate documents." },
      { status: 403 }
    );
  }

  const rl = checkPublicRateLimit("api_upload", getRealClientIp(req));
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Upload rate limit reached. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  try {
    const formData = await req.formData();
    const candidateId = String(formData.get("candidateId") ?? "");
    const jobApplicationId = String(formData.get("jobApplicationId") ?? "") || null;
    const rawDocType = String(formData.get("docType") ?? "cv");
    const file = formData.get("file");

    if (!z.string().uuid().safeParse(candidateId).success) {
      return NextResponse.json({ error: "Valid candidateId is required." }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Select a document file to upload." }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const docType = (HR_DOC_TYPES as readonly string[]).includes(rawDocType)
      ? (rawDocType as HrDocType)
      : "cv";

    const doc = await storeHrCandidateDocument({
      candidateId,
      jobApplicationId:
        jobApplicationId && z.string().uuid().safeParse(jobApplicationId).success
          ? jobApplicationId
          : null,
      docType,
      originalFilename: file.name || "document.pdf",
      buffer,
      uploadedBy: user.id,
    });

    return NextResponse.json({ ok: true, document: doc }, { status: 201 });
  } catch (err) {
    if (err instanceof HrRecruitmentError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/hr/documents error:", err);
    return NextResponse.json({ error: "Could not upload document." }, { status: 500 });
  }
}
