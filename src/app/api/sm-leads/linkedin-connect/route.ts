import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  connectLinkedInOrganization,
  disconnectLinkedInOrganization,
  discoverLinkedInOrganizations,
  getLinkedInConnectionView,
  MEC_LINKEDIN_ADMIN_URL,
  MEC_LINKEDIN_ORG_ID,
  MEC_LINKEDIN_URL,
  resolveLinkedInSigningSecret,
  syncLinkedInLeadFormResponses,
} from "@/server/services/linkedin-leads-service";
import { getSmLeadsDashboard } from "@/server/services/sm-leads-service";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("discover"),
    accessToken: z.string().trim().min(10, "Paste your LinkedIn OAuth Access Token."),
  }),
  z.object({
    action: z.literal("connect"),
    organizationId: z.string().trim().min(3, "Enter the LinkedIn numeric Organization ID."),
    accessToken: z.string().trim().optional(),
    clientId: z.string().trim().optional(),
    clientSecret: z.string().trim().optional(),
    pageName: z.string().trim().optional(),
  }),
  z.object({
    action: z.literal("sync"),
  }),
  z.object({
    action: z.literal("disconnect"),
  }),
]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "marketing" &&
    user.role !== "admissions_officer" &&
    user.role !== "leadership"
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [connection, secret] = await Promise.all([
    getLinkedInConnectionView(),
    resolveLinkedInSigningSecret(),
  ]);

  const appUrl = (
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://educrm-snowy.vercel.app"
  ).replace(/\/+$/, "");

  return NextResponse.json({
    linkedinUrl: MEC_LINKEDIN_URL,
    adminDashboardUrl: MEC_LINKEDIN_ADMIN_URL,
    defaultOrganizationId: MEC_LINKEDIN_ORG_ID,
    ctaCaptureUrl: `${appUrl}/linkedin`,
    webhookCallbackUrl: `${appUrl}/api/webhooks/linkedin`,
    signingSecretConfigured: Boolean(secret),
    canConfigure:
      user.role === "super_admin" ||
      user.role === "head_of_admissions" ||
      user.role === "marketing",
    linkedin: connection,
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (
    user.role !== "super_admin" &&
    user.role !== "head_of_admissions" &&
    user.role !== "marketing"
  ) {
    return NextResponse.json(
      { error: "Only Super Admin, Admin, or Communications/ICT Officer can configure LinkedIn." },
      { status: 403 }
    );
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 }
    );
  }

  try {
    if (parsed.data.action === "discover") {
      const organizations = await discoverLinkedInOrganizations(parsed.data.accessToken);
      return NextResponse.json({ ok: true, organizations });
    }

    if (parsed.data.action === "disconnect") {
      const connection = await disconnectLinkedInOrganization(user);
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, connection, data });
    }

    if (parsed.data.action === "sync") {
      const syncResult = await syncLinkedInLeadFormResponses();
      const data = await getSmLeadsDashboard(user);
      return NextResponse.json({ ok: true, syncResult, data });
    }

    const connection = await connectLinkedInOrganization(parsed.data, user);
    const syncResult = await syncLinkedInLeadFormResponses().catch(() => null);
    const data = await getSmLeadsDashboard(user);
    return NextResponse.json({ ok: true, connection, syncResult, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not connect LinkedIn.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
