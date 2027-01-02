import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  getMailboxConnectionForAdmin,
  MailboxConfigError,
  saveMailboxConnection,
  type SaveMailboxConnectionInput,
} from "@/server/services/mailbox-connection-service";
import { assertSafeMailHost } from "@/server/security/ssrf";
import { z } from "zod";

const portSchema = z.coerce.number().int().min(1).max(65535).optional().nullable();
const mailboxPatchSchema = z
  .object({
    imapHost: z.string().trim().max(253).optional().nullable(),
    smtpHost: z.string().trim().max(253).optional().nullable(),
    imapPort: portSchema,
    smtpPort: portSchema,
  })
  .passthrough();

function getAppOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = req.headers.get("x-forwarded-proto") ?? "http";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
  return `${proto}://${host}`;
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const connection = await getMailboxConnectionForAdmin(actor);
    const googleRedirectUri = `${getAppOrigin(req)}/api/settings/mailbox/google/callback`;
    return NextResponse.json({ connection, googleRedirectUri });
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not load mailbox settings.";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const raw = await req.json().catch(() => null);
    const parsed = mailboxPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid mailbox settings." },
        { status: 400 }
      );
    }
    if (parsed.data.imapHost) assertSafeMailHost(parsed.data.imapHost);
    if (parsed.data.smtpHost) assertSafeMailHost(parsed.data.smtpHost);

    const body = raw as SaveMailboxConnectionInput;
    const connection = await saveMailboxConnection(body, actor);
    const googleRedirectUri = `${getAppOrigin(req)}/api/settings/mailbox/google/callback`;
    return NextResponse.json({ connection, googleRedirectUri });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 400;
    const message = err instanceof Error ? err.message : "Could not save mailbox settings.";
    return NextResponse.json({ error: message }, { status });
  }
}
