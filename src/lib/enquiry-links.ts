/** Letters and digits that cannot be confused when read aloud or copied from a poster (no 0/O, 1/I/L). */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ENQUIRY_CODE_LENGTH = 6;

export function generateEnquiryCode(): string {
  // Rejection sampling keeps every character equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = "";
  while (code.length < ENQUIRY_CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < limit) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

/** "k7m-3pq " -> "K7M3PQ", so a code typed from paper still matches. */
export function normaliseReferralCode(raw?: string | null): string | null {
  const clean = (raw ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return clean || null;
}

export function qrShortPath(code: string): string {
  return `/q/${encodeURIComponent(code)}`;
}

export function referralShortPath(code: string): string {
  return `/r/${encodeURIComponent(code)}`;
}
