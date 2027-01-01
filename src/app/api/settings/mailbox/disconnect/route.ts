import { NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  disconnectMailboxConnection,
  MailboxConfigError,
} from "@/server/services/mailbox-connection-service";

export async function POST() {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const connection = await disconnectMailboxConnection(actor);
    return NextResponse.json({ connection });
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not disconnect mailbox.";
    return NextResponse.json({ error: message }, { status });
  }
}
