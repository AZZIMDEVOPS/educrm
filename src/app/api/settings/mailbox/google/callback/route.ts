import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import { completeGoogleWorkspaceOAuth } from "@/server/services/mailbox-connection-service";

const STATE_COOKIE = "mec_google_oauth_state";

function getAppOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = req.headers.get("x-forwarded-proto") ?? "http";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
  return `${proto}://${host}`;
}

export async function GET(req: NextRequest) {
  const origin = getAppOrigin(req);
  const redirectBack = (params: Record<string, string>) => {
    const u = new URL("/settings", origin);
    u.searchParams.set("tab", "mailbox");
    for (const [k, v] of Object.entries(params)) {
      u.searchParams.set(k, v);
    }
    const res = NextResponse.redirect(u.toString());
    res.cookies.set(STATE_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: origin.startsWith("https://"),
      path: "/api/settings/mailbox/google/callback",
      maxAge: 0,
    });
    return res;
  };

  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const errorParam = req.nextUrl.searchParams.get("error");
    if (errorParam) {
      return redirectBack({
        googleError: `Google sign-in was cancelled or refused (${errorParam}).`,
      });
    }

    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const savedState = req.cookies.get(STATE_COOKIE)?.value;

    if (!code || !state || !savedState || state !== savedState) {
      return redirectBack({
        googleError: "Google sign-in check failed (expired or mismatched state). Please try again.",
      });
    }

    const redirectUri = `${origin}/api/settings/mailbox/google/callback`;
    await completeGoogleWorkspaceOAuth({
      actor,
      code,
      redirectUri,
    });

    return redirectBack({ google: "connected" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not finish connecting Google Workspace.";
    return redirectBack({ googleError: msg.slice(0, 200) });
  }
}
