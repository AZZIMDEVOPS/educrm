import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  evaluateFamilyAccess,
  ForbiddenError,
  NotFoundError,
} from "@/server/services/family-service";
import {
  draftMissingDocumentsNudge,
  draftOutboundMessage,
  listApprovalQueue,
  previewOutboundMessage,
} from "@/server/services/message-service";
import type { TemplateLanguage } from "@/server/services/template-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const sp = req.nextUrl.searchParams;
    const familyId = sp.get("familyId") ?? undefined;
    if (familyId) {
      await evaluateFamilyAccess(familyId, user);
    }
    const messages = await listApprovalQueue(user, {
      familyId,
      ownerId: sp.get("ownerId") ?? undefined,
    });
    return NextResponse.json({ messages });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("GET /api/messages error:", err);
    return NextResponse.json({ error: "Could not load messages." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const body = await req.json();

    if (body.action === "preview") {
      const rendered = await previewOutboundMessage(
        {
          familyId: String(body.familyId ?? ""),
          guardianId: String(body.guardianId ?? ""),
          applicationId: body.applicationId ? String(body.applicationId) : null,
          visitId: body.visitId ? String(body.visitId) : null,
          templateId: body.templateId ? String(body.templateId) : null,
          language: (body.language === "sw" ? "sw" : "en") as TemplateLanguage,
          subject: body.subject ? String(body.subject) : "",
          body: body.body ? String(body.body) : "",
        },
        user
      );
      return NextResponse.json({ preview: rendered });
    }

    if (body.action === "missing_documents_nudge") {
      const res = await draftMissingDocumentsNudge(String(body.applicationId ?? ""), user);
      return NextResponse.json(res, { status: 201 });
    }

    const created = await draftOutboundMessage(
      {
        familyId: String(body.familyId ?? ""),
        guardianId: String(body.guardianId ?? ""),
        applicationId: body.applicationId ? String(body.applicationId) : null,
        templateId: body.templateId ? String(body.templateId) : null,
        language: body.language === "sw" ? "sw" : "en",
        category: body.category === "marketing" ? "marketing" : "service",
        subject: String(body.subject ?? ""),
        body: String(body.body ?? ""),
        inReplyTo: body.inReplyTo ? String(body.inReplyTo) : null,
        referencesHeader: body.referencesHeader ? String(body.referencesHeader) : null,
        replyToInboundEmailId: body.replyToInboundEmailId
          ? String(body.replyToInboundEmailId)
          : null,
        messageKind: "manual",
      },
      user
    );
    return NextResponse.json({ message: created }, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save draft." },
      { status: 400 }
    );
  }
}
