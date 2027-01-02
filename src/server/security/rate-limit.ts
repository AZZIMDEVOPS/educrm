import type { NextRequest } from "next/server";

interface BucketConfig {
  maxRequests: number;
  windowMs: number;
}

/**
 * Generous per-IP limits so families sharing mobile CGNAT or school Wi-Fi
 * are never blocked in normal use, while abusive bots are throttled.
 */
const DEFAULT_BUCKETS = {
  challenge: { maxRequests: 60, windowMs: 15 * 60 * 1000 },
  draft: { maxRequests: 120, windowMs: 15 * 60 * 1000 },
  submit: { maxRequests: 30, windowMs: 15 * 60 * 1000 },
  stop: { maxRequests: 20, windowMs: 15 * 60 * 1000 },
  apply_start: { maxRequests: 30, windowMs: 15 * 60 * 1000 },
  apply_save: { maxRequests: 400, windowMs: 15 * 60 * 1000 },
  apply_upload: { maxRequests: 60, windowMs: 15 * 60 * 1000 },
  social_webhook: { maxRequests: 120, windowMs: 15 * 60 * 1000 },
  website_webhook: { maxRequests: 120, windowMs: 15 * 60 * 1000 },
  instagram_bio: { maxRequests: 40, windowMs: 15 * 60 * 1000 },
  linkedin_cta: { maxRequests: 40, windowMs: 15 * 60 * 1000 },
  tiktok_bio: { maxRequests: 40, windowMs: 15 * 60 * 1000 },
  auth_login: { maxRequests: 20, windowMs: 15 * 60 * 1000 },
  auth_password_change: { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  auth_2fa: { maxRequests: 15, windowMs: 15 * 60 * 1000 },
  api_upload: { maxRequests: 45, windowMs: 15 * 60 * 1000 },
  api_export: { maxRequests: 30, windowMs: 15 * 60 * 1000 },
} satisfies Record<string, BucketConfig>;

export type PublicRateLimitBucket = keyof typeof DEFAULT_BUCKETS;

const hitLog = new Map<string, number[]>();

/**
 * Extracts the real visitor IP forwarded by Nginx (`X-Real-IP` first, then
 * first entry in `X-Forwarded-For`), never falling back to a proxy header if
 * a real IP is available.
 */
export function getRealClientIp(req: NextRequest | Request): string {
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }

  return "127.0.0.1";
}

export function checkPublicRateLimit(
  bucket: PublicRateLimitBucket,
  ip: string,
  overrideMax?: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const cfg = DEFAULT_BUCKETS[bucket];
  const envOverrideKey = `PUBLIC_RL_${bucket.toUpperCase()}_MAX`;
  const envMax = process.env[envOverrideKey] ? Number(process.env[envOverrideKey]) : NaN;
  const maxRequests =
    typeof overrideMax === "number"
      ? overrideMax
      : Number.isFinite(envMax) && envMax > 0
      ? envMax
      : cfg.maxRequests;

  const now = Date.now();
  const cutoff = now - cfg.windowMs;
  const key = `${bucket}:${ip}`;

  const recent = (hitLog.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + cfg.windowMs - now) / 1000));
    hitLog.set(key, recent);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  recent.push(now);
  hitLog.set(key, recent);

  // Opportunistic cleanup to keep memory bounded
  if (hitLog.size > 5000) {
    for (const [k, list] of hitLog.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) hitLog.delete(k);
      else hitLog.set(k, kept);
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - recent.length),
    retryAfterSeconds: 0,
  };
}

export function resetPublicRateLimits() {
  hitLog.clear();
}
