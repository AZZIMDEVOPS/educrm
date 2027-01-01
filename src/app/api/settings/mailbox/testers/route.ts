import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission, type SessionUser } from "@/server/auth/session";
import { getMailboxConnectionForAdmin } from "@/server/services/mailbox-connection-service";
import { addTesterEmail, removeTesterEmail } from "@/server/services/tester-emails-service";

const bodySchema = z.object({ email: z.string().max(500) });

async function handle(
  req: NextRequest,
  change: (email: string, actor: SessionUser) => Promise<string[]>
) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const body = bodySchema.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return NextResponse.json({ error: "Enter an email address." }, { status: 400 });
    }
    await change(body.data.email, actor);
    return NextResponse.json({ connection: await getMailboxConnectionForAdmin(actor) });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 500;
    const message =
      status < 500 && err instanceof Error ? err.message : "Could not change the tester emails.";
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(req: NextRequest) {
  return handle(req, addTesterEmail);
}

export async function DELETE(req: NextRequest) {
  return handle(req, removeTesterEmail);
}
