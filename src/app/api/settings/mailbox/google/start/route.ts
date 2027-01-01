import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import {
  MailboxConfigError,
  startGoogleWorkspaceOAuth,
} from "@/server/services/mailbox-connection-service";

const STATE_COOKIE = "mec_google_oauth_state";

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
    const state = crypto.randomBytes(24).toString("hex");
    const redirectUri = `${getAppOrigin(req)}/api/settings/mailbox/google/callback`;
    const authUrl = await startGoogleWorkspaceOAuth({
      actor,
      redirectUri,
      state,
    });

    const res = NextResponse.redirect(authUrl);
    res.cookies.set(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: redirectUri.startsWith("https://"),
      path: "/api/settings/mailbox/google/callback",
      maxAge: 600,
    });
    return res;
  } catch (err) {
    if (err instanceof MailboxConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const status = (err as { status?: number })?.status ?? 500;
    const message = err instanceof Error ? err.message : "Could not start Google sign-in.";
    return NextResponse.json({ error: message }, { status });
  }
}
