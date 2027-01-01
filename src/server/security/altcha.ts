import crypto from "crypto";
import {
  createChallenge,
  verifySolution,
  type Challenge,
  type Solution,
} from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";

const usedChallenges = new Map<string, number>();

function getHmacKey(): string {
  const key = process.env.ALTCHA_HMAC_KEY?.trim();
  if (!key || key.length < 16) {
    throw new Error("ALTCHA_HMAC_KEY is not configured in environment.");
  }
  return key;
}

function pruneUsedChallenges(nowMs: number) {
  if (usedChallenges.size < 200) return;
  for (const [k, exp] of usedChallenges.entries()) {
    if (exp <= nowMs) usedChallenges.delete(k);
  }
}

export async function generateAltchaChallenge(): Promise<Challenge> {
  const hmacSignatureSecret = getHmacKey();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  return createChallenge({
    algorithm: "PBKDF2/SHA-256",
    cost: 5000,
    deriveKey,
    hmacSignatureSecret,
    expiresAt,
  });
}

/**
 * Verifies a base64 ALTCHA v2 payload (`{ challenge, solution }`) and ensures
 * single-use replay protection.
 */
export async function verifyAltchaPayload(payload: string): Promise<boolean> {
  if (!payload || typeof payload !== "string" || payload.length > 8192) {
    return false;
  }

  let decoded: { challenge?: Challenge; solution?: Solution };
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as {
      challenge?: Challenge;
      solution?: Solution;
    };
  } catch {
    return false;
  }

  if (
    !decoded.challenge?.parameters?.nonce ||
    !decoded.challenge?.parameters?.salt ||
    !decoded.solution
  ) {
    return false;
  }

  const challengeKey = `${decoded.challenge.parameters.nonce}:${decoded.challenge.parameters.salt}`;
  const nowMs = Date.now();
  pruneUsedChallenges(nowMs);
  if (usedChallenges.has(challengeKey)) {
    return false;
  }

  const hmacSignatureSecret = getHmacKey();
  const result = await verifySolution({
    challenge: decoded.challenge,
    solution: decoded.solution,
    deriveKey,
    hmacSignatureSecret,
  });

  if (!result.verified || result.expired) return false;

  // Remember for 15 minutes to prevent replay within expiry window
  usedChallenges.set(challengeKey, nowMs + 15 * 60 * 1000);
  return true;
}

/**
 * Signs a short-lived token proving this browser tab's draftTokenHash has passed
 * ALTCHA, so subsequent edits and final Send on the same draft do not re-prompt.
 */
export function signAltchaPass(draftTokenHash: string, ttlMs = 2 * 60 * 60 * 1000): string {
  const exp = Date.now() + ttlMs;
  const data = `altcha:${draftTokenHash}:${exp}`;
  const sig = crypto.createHmac("sha256", getHmacKey()).update(data).digest("hex");
  return Buffer.from(`${exp}.${sig}`).toString("base64url");
}

export function verifyAltchaPass(pass: string | undefined | null, draftTokenHash: string): boolean {
  if (!pass || typeof pass !== "string") return false;
  try {
    const decoded = Buffer.from(pass, "base64url").toString("utf8");
    const [expStr, sig] = decoded.split(".");
    const exp = Number(expStr);
    if (!exp || !sig || exp < Date.now()) return false;
    const data = `altcha:${draftTokenHash}:${exp}`;
    const expected = crypto.createHmac("sha256", getHmacKey()).update(data).digest("hex");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Signs a familyId after a successful Send so "Enquire for another child" can attach
 * the second child to the same family without trusting an arbitrary client-supplied UUID.
 */
export function signSameFamilyToken(familyId: string, ttlMs = 60 * 60 * 1000): string {
  const exp = Date.now() + ttlMs;
  const data = `samefam:${familyId}:${exp}`;
  const sig = crypto.createHmac("sha256", getHmacKey()).update(data).digest("hex");
  return Buffer.from(`${familyId}.${exp}.${sig}`).toString("base64url");
}

export function verifySameFamilyToken(token: string | undefined | null): string | null {
  if (!token || typeof token !== "string") return null;
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const [familyId, expStr, sig] = decoded.split(".");
    const exp = Number(expStr);
    if (!familyId || !exp || !sig || exp < Date.now()) return null;
    const data = `samefam:${familyId}:${exp}`;
    const expected = crypto.createHmac("sha256", getHmacKey()).update(data).digest("hex");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return familyId;
  } catch {
    return null;
  }
}
