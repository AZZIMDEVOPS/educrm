import { NextRequest, NextResponse } from "next/server";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Endpoints that authenticate via webhook signatures/secrets or public forms
 * rather than session cookies — exempt from same-origin browser CSRF checks.
 */
function isCsrfExemptPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/webhooks/") ||
    pathname.startsWith("/api/public/") ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/demo" ||
    pathname === "/api/health"
  );
}

function getAllowedHosts(req: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const reqHost = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "")
    .split(",")[0]
    ?.trim()
    .toLowerCase();
  if (reqHost) hosts.add(reqHost);

  for (const raw of [process.env.APP_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (!raw) continue;
    try {
      hosts.add(new URL(raw).host.toLowerCase());
    } catch {
      // ignore malformed env
    }
  }
  return hosts;
}

function isOriginAllowed(headerVal: string | null, allowedHosts: Set<string>): boolean {
  if (!headerVal) return false;
  try {
    const parsed = new URL(headerVal);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    return allowedHosts.has(parsed.host.toLowerCase());
  } catch {
    return false;
  }
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api/")) {
    // 1. Guard against oversized non-multipart API payloads (DoS protection)
    const contentLength = Number(req.headers.get("content-length") ?? "0");
    const contentType = req.headers.get("content-type") ?? "";
    const isMultipart = contentType.toLowerCase().includes("multipart/form-data");
    const maxBytes = isMultipart ? 15 * 1024 * 1024 : 2 * 1024 * 1024;
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return NextResponse.json(
        { error: "Request payload exceeds the maximum permitted size." },
        { status: 413 }
      );
    }

    // 2. Enforce CSRF Origin / Referer verification on state-changing authenticated API calls
    if (MUTATING_METHODS.has(req.method) && !isCsrfExemptPath(pathname)) {
      const origin = req.headers.get("origin");
      const referer = req.headers.get("referer");
      const secFetchSite = req.headers.get("sec-fetch-site");

      if (secFetchSite === "cross-site") {
        return NextResponse.json(
          { error: "Cross-site state-changing requests are not permitted." },
          { status: 403 }
        );
      }

      const allowedHosts = getAllowedHosts(req);
      if (origin && !isOriginAllowed(origin, allowedHosts)) {
        return NextResponse.json(
          { error: "Invalid request origin (CSRF protection)." },
          { status: 403 }
        );
      }
      if (!origin && referer && !isOriginAllowed(referer, allowedHosts)) {
        return NextResponse.json(
          { error: "Invalid request referer (CSRF protection)." },
          { status: 403 }
        );
      }
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};
