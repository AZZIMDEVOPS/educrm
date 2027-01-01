import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  MailboxConfigError,
  sendMailboxTestEmail,
} from "@/server/services/mailbox-connection-service";

export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const body = (await req.json().catch(() => ({}))) as { toEmail?: string };
    const result = await sendMailboxTestEmail(String(body.toEmail ?? ""), actor);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not send test email.";
    return NextResponse.json({ error: message }, { status });
  }
}
