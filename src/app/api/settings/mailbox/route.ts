import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  getMailboxConnectionForAdmin,
  MailboxConfigError,
  saveMailboxConnection,
  type SaveMailboxConnectionInput,
} from "@/server/services/mailbox-connection-service";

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
    const body = (await req.json()) as SaveMailboxConnectionInput;
    const connection = await saveMailboxConnection(body, actor);
    const googleRedirectUri = `${getAppOrigin(req)}/api/settings/mailbox/google/callback`;
    return NextResponse.json({ connection, googleRedirectUri });
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not save mailbox settings.";
    return NextResponse.json({ error: message }, { status });
  }
}
