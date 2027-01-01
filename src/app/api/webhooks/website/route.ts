import { NextRequest, NextResponse } from "next/server";
import type { HrDocType } from "@/lib/leads-constants";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  ingestWebsiteSubmission,
  verifyWebsiteWebhookSecret,
} from "@/server/services/website-leads-service";

const ALLOWED_ORIGINS = new Set([
  "https://moieducentre.ac.ke",
  "https://www.moieducentre.ac.ke",
  "https://moi-educational-centre.vercel.app",
  "http://localhost:3000",
]);

function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  if (ALLOWED_ORIGINS.has(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-MEC-Webhook-Secret",
    };
  }
  return {};
}

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

export async function GET(req: NextRequest) {
  return NextResponse.json(
    {
      endpoint: "/api/webhooks/website",
      connectedWebsite: "https://www.moieducentre.ac.ke",
      cpanelBridge: "https://www.moieducentre.ac.ke/api/submit-form.php",
      webhookSecretConfigured: Boolean(process.env.WEBSITE_WEBHOOK_SECRET?.trim()),
      accepts: ["application/json", "multipart/form-data"],
      compatibleWith: [
        "www.moieducentre.ac.ke /api/submit-form.php envelope ({ recipient, formType, subject, replyTo, senderName, data })",
        "FormSubmit flat JSON ({ ...data, _subject, _replyto })",
        "Direct structured JSON / multipart CV uploads",
      ],
      classifiedTypes: [
        "student_application",
        "general_enquiry",
        "contact_form",
        "school_visit",
        "staff_application",
        "talent_pool",
        "other_enquiry",
      ],
      status: "ready",
    },
    { headers: corsHeaders(req) }
  );
}

/**
 * Live capture endpoint for all Moi Educational Centre website forms (`moieducentre.ac.ke`).
 * Supports JSON payloads (including `submit-form.php` forwarding) AND `multipart/form-data`
 * with CV / certificate attachments for HR recruitment forms.
 */
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("website_webhook", ip);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many submissions. Please try again shortly." }, { status: 429, headers });
  }

  const secretHeader =
    req.headers.get("x-mec-webhook-secret") ?? req.headers.get("authorization");
  if (!verifyWebsiteWebhookSecret(secretHeader)) {
    return NextResponse.json({ error: "Invalid webhook secret." }, { status: 401, headers });
  }

  try {
    const contentType = req.headers.get("content-type") ?? "";
    let payload: Record<string, unknown> = {};
    const documents: Array<{ originalFilename: string; buffer: Buffer; docType?: HrDocType }> = [];

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      for (const [key, val] of formData.entries()) {
        if (val instanceof File && val.size > 0) {
          const buf = Buffer.from(await val.arrayBuffer());
          const lowerKey = key.toLowerCase();
          const docType: HrDocType = lowerKey.includes("cover")
            ? "cover_letter"
            : lowerKey.includes("tsc")
              ? "tsc_certificate"
              : lowerKey.includes("cert")
                ? "certificate"
                : "cv";
          documents.push({
            originalFilename: val.name || `${key}.pdf`,
            buffer: buf,
            docType,
          });
        } else if (typeof val === "string") {
          payload[key] = val;
        }
      }
    } else {
      const raw = await req.json().catch(() => null);
      if (!raw || typeof raw !== "object") {
        return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers });
      }
      payload = raw as Record<string, unknown>;
    }

    const result = await ingestWebsiteSubmission(payload, {
      documents: documents.length > 0 ? documents : undefined,
      simulateDestinationFailure: payload._simulateFailure === true,
    });

    return NextResponse.json({ ok: true, ...result }, { status: 201, headers });
  } catch (err) {
    console.error("POST /api/webhooks/website error:", err);
    return NextResponse.json(
      { error: "Could not process website submission." },
      { status: 500, headers }
    );
  }
}
