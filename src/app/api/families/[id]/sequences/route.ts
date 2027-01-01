import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  previewSequenceStart,
  startSequenceForApplication,
  stopSequenceEnrolmentById,
} from "@/server/services/sequence-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  // Role check FIRST before body parsing (Rule 18)
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "admissions_officer"
  ) {
    return NextResponse.json(
      { error: "Your role cannot manage follow-up sequences." },
      { status: 403 }
    );
  }

  try {
    const { id: familyId } = await context.params;
    const body = await req.json();
    const action = String(body?.action ?? "");

    if (action === "preview") {
      const guardianId = String(body.guardianId ?? "").trim();
      if (!guardianId) {
        return NextResponse.json({ error: "guardianId is required." }, { status: 400 });
      }
      const preview = await previewSequenceStart(
        {
          familyId,
          applicationId: String(body.applicationId ?? ""),
          sequenceId: String(body.sequenceId ?? ""),
          guardianId,
        },
        user
      );
      return NextResponse.json(preview);
    }

    if (action === "start") {
      const guardianId = String(body.guardianId ?? "").trim();
      if (!guardianId) {
        return NextResponse.json({ error: "guardianId is required." }, { status: 400 });
      }
      const started = await startSequenceForApplication(
        {
          familyId,
          applicationId: String(body.applicationId ?? ""),
          sequenceId: String(body.sequenceId ?? ""),
          guardianId,
        },
        user
      );
      return NextResponse.json({ enrolment: started }, { status: 201 });
    }

    if (action === "stop") {
      const enrolmentId = String(body.enrolmentId ?? "");
      if (!enrolmentId) {
        return NextResponse.json({ error: "enrolmentId is required." }, { status: 400 });
      }
      const applicationId = body.applicationId ? String(body.applicationId).trim() : undefined;
      const stopped = await stopSequenceEnrolmentById(
        enrolmentId,
        body.reason ? String(body.reason) : "Stopped by staff",
        user,
        { familyId, applicationId }
      );
      return NextResponse.json({ enrolment: stopped });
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
      { error: err instanceof Error ? err.message : "Could not process sequence request." },
      { status: 400 }
    );
  }
}
