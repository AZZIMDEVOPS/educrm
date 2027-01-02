import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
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
import { optionalSafeTextSchema, safeTextSchema } from "@/lib/validation";

const optUuid = z.string().uuid().optional().nullable();

const postMessageSchema = z.union([
  z.object({
    action: z.literal("preview"),
    familyId: z.string().uuid("Valid familyId is required."),
    guardianId: z.string().uuid("Valid guardianId is required."),
    applicationId: optUuid,
    visitId: optUuid,
    templateId: optUuid,
    language: z.enum(["en", "sw"]).default("en"),
    subject: optionalSafeTextSchema("Subject", 240),
    body: optionalSafeTextSchema("Message body", 8000),
  }),
  z.object({
    action: z.literal("missing_documents_nudge"),
    applicationId: z.string().uuid("Valid applicationId is required."),
  }),
  z.object({
    action: z.undefined().optional(),
    familyId: z.string().uuid("Valid familyId is required."),
    guardianId: z.string().uuid("Valid guardianId is required."),
    applicationId: optUuid,
    templateId: optUuid,
    language: z.enum(["en", "sw"]).default("en"),
    category: z.enum(["service", "marketing"]).default("service"),
    subject: safeTextSchema("Subject", 1, 240),
    body: safeTextSchema("Message body", 1, 8000),
    inReplyTo: optionalSafeTextSchema("In-Reply-To", 400),
    referencesHeader: optionalSafeTextSchema("References", 1200),
    replyToInboundEmailId: optUuid,
  }),
]);

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const sp = req.nextUrl.searchParams;
    const familyId = sp.get("familyId") ?? undefined;
    if (familyId) {
      if (!z.string().uuid().safeParse(familyId).success) {
        return NextResponse.json({ error: "Invalid familyId." }, { status: 400 });
      }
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
    const raw = await req.json().catch(() => null);
    const parsed = postMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid message payload." },
        { status: 400 }
      );
    }

    const body = parsed.data;
    if (body.action === "preview") {
      const rendered = await previewOutboundMessage(
        {
          familyId: body.familyId,
          guardianId: body.guardianId,
          applicationId: body.applicationId ?? null,
          visitId: body.visitId ?? null,
          templateId: body.templateId ?? null,
          language: body.language as TemplateLanguage,
          subject: body.subject,
          body: body.body,
        },
        user
      );
      return NextResponse.json({ preview: rendered });
    }

    if (body.action === "missing_documents_nudge") {
      const res = await draftMissingDocumentsNudge(body.applicationId, user);
      return NextResponse.json(res, { status: 201 });
    }

    const created = await draftOutboundMessage(
      {
        familyId: body.familyId,
        guardianId: body.guardianId,
        applicationId: body.applicationId ?? null,
        templateId: body.templateId ?? null,
        language: body.language,
        category: body.category,
        subject: body.subject,
        body: body.body,
        inReplyTo: body.inReplyTo || null,
        referencesHeader: body.referencesHeader || null,
        replyToInboundEmailId: body.replyToInboundEmailId ?? null,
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
