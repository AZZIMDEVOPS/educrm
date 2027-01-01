import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { canViewWebsiteLeads } from "@/server/services/website-leads-service";

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  if (!canViewWebsiteLeads(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const appUrl = (
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://educrm-snowy.vercel.app"
  ).replace(/\/+$/, "");

  let websiteReachable = false;
  let websiteStatus: number | null = null;
  let phpEndpointReachable = false;
  let phpStatus: number | null = null;

  try {
    const res = await fetch("https://www.moieducentre.ac.ke/", {
      method: "HEAD",
      signal: AbortSignal.timeout(5000),
    });
    websiteStatus = res.status;
    websiteReachable = res.status >= 200 && res.status < 400;
  } catch {
    websiteReachable = false;
  }

  try {
    const res = await fetch("https://www.moieducentre.ac.ke/api/submit-form.php", {
      method: "OPTIONS",
      signal: AbortSignal.timeout(5000),
    });
    phpStatus = res.status;
    phpEndpointReachable = res.status >= 200 && res.status < 500;
  } catch {
    phpEndpointReachable = false;
  }

  return NextResponse.json({
    websiteUrl: "https://www.moieducentre.ac.ke",
    cpanelEndpoint: "https://www.moieducentre.ac.ke/api/submit-form.php",
    crmWebhookUrl: `${appUrl}/api/webhooks/website`,
    webhookSecretConfigured: Boolean(process.env.WEBSITE_WEBHOOK_SECRET?.trim()),
    websiteReachable,
    websiteStatus,
    phpEndpointReachable,
    phpStatus,
    checkedAt: new Date().toISOString(),
  });
}
