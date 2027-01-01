import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  getMailboxSyncStatus,
  processInboundMailbox,
  simulateFakeInboundEmail,
} from "@/server/services/inbound-email-service";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can view mailbox sync status." },
      { status: 403 }
    );
  }

  try {
    const status = await getMailboxSyncStatus(user);
    return NextResponse.json(status);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load mailbox sync status." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can simulate incoming emails." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();

    if (body?.action === "sync_now") {
      const syncResult = await processInboundMailbox();
      return NextResponse.json({ syncResult });
    }

    const result = await simulateFakeInboundEmail(
      {
        fromEmail: String(body?.fromEmail ?? ""),
        fromName: body?.fromName ? String(body.fromName) : null,
        subject: String(body?.subject ?? ""),
        bodyText: String(body?.bodyText ?? ""),
        inReplyTo: body?.inReplyTo ? String(body.inReplyTo) : null,
        references: Array.isArray(body?.references)
          ? body.references.map((x: unknown) => String(x))
          : [],
        headers:
          body?.headers && typeof body.headers === "object"
            ? (body.headers as Record<string, string>)
            : {},
        attachments: Array.isArray(body?.attachments) ? body.attachments : [],
        receivedAt: body?.receivedAt ? String(body.receivedAt) : undefined,
        runSyncNow: body?.runSyncNow !== false,
      },
      user
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not simulate incoming email." },
      { status: 400 }
    );
  }
}
