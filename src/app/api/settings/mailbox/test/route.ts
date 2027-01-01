import { NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  MailboxConfigError,
  testMailboxConnection,
} from "@/server/services/mailbox-connection-service";

export async function POST() {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const result = await testMailboxConnection(actor);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not test mailbox connection.";
    return NextResponse.json({ error: message }, { status });
  }
}
