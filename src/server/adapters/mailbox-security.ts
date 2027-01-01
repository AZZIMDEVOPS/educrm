import dns from "node:dns/promises";
import net from "node:net";
import nodemailer, { type SendMailOptions } from "nodemailer";
import type { OutboundEmailPayload } from "./email-adapter";

export const ALLOWED_IMAP_PORTS = [993] as const;
export const ALLOWED_SMTP_PORTS = [465, 587] as const;

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookup: DnsLookupFn = async (hostname) => {
  return dns.lookup(hostname, { all: true, verbatim: true });
};

let testDnsLookupOverride: DnsLookupFn | null = null;

export function setTestDnsLookup(fn: DnsLookupFn | null): void {
  testDnsLookupOverride = fn;
}

/**
 * Returns true if an IPv4 or IPv6 address is loopback, private, link-local,
 * carrier-grade NAT, multicast, unspecified, or otherwise non-public.
 */
export function isPrivateOrLocalIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrLocalIp(mapped);
    }
    const hexParts = mapped.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrLocalIp(ipv4);
      }
    }
    return true;
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    // 0.0.0.0/8 (this network)
    if (a === 0) return true;
    // 10.0.0.0/8 (RFC 1918)
    if (a === 10) return true;
    // 100.64.0.0/10 (CGNAT RFC 6598)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (RFC 1918)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.0.0.0/24, 192.0.2.0/24
    if (a === 192 && b === 0) return true;
    // 192.168.0.0/16 (RFC 1918)
    if (a === 192 && b === 168) return true;
    // 198.18.0.0/15 (benchmarking)
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    // Unspecified (::) and loopback (::1)
    if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:0" || ip === "0:0:0:0:0:0:0:1") {
      return true;
    }
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) return true;
    // Unique Local Addresses fc00::/7
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    // Site-local (deprecated) fec0::/10
    if ((firstHextet & 0xffc0) === 0xfec0) return true;
    // Multicast ff00::/8
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

/**
 * Validates that a mail server hostname is a syntactically valid public host
 * and does not point to localhost, a local domain, or a private/loopback IP.
 * Resolves DNS to reject private IPs behind hostnames as well.
 */
export async function validatePublicMailHost(
  rawHost: string,
  label = "Server address",
  options?: { skipDns?: boolean; dnsLookup?: DnsLookupFn }
): Promise<string> {
  const host = rawHost.trim().toLowerCase();
  if (!host) {
    throw new Error(`${label} is required.`);
  }
  if (host.length > 253) {
    throw new Error(`${label} is too long.`);
  }
  if (/[\s/@:?#\\]/.test(host)) {
    throw new Error(`${label} must be a hostname only (no http://, spaces, or port).`);
  }

  // Reject local/internal hostnames immediately
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".lan") ||
    host === "ip6-localhost" ||
    host === "metadata.google.internal"
  ) {
    throw new Error(`${label} cannot be a local or private server address.`);
  }

  // If raw IP literal was supplied, reject any private/local IP
  const bareIp = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bareIp) !== 0) {
    if (isPrivateOrLocalIp(bareIp)) {
      throw new Error(`${label} cannot be a local or private IP address.`);
    }
    return bareIp;
  }

  // Must look like a public DNS hostname (at least one dot, valid labels)
  if (!host.includes(".")) {
    throw new Error(`${label} must be a full public server hostname (e.g. mail.example.com).`);
  }
  const labels = host.split(".");
  for (const part of labels) {
    if (!part || part.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)) {
      throw new Error(`${label} is not a valid server hostname.`);
    }
  }

  if (!options?.skipDns) {
    const lookup = options?.dnsLookup ?? testDnsLookupOverride ?? defaultDnsLookup;
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await lookup(host);
    } catch {
      throw new Error(`Could not find ${label} "${host}". Check the spelling and try again.`);
    }
    if (!addresses || addresses.length === 0) {
      throw new Error(`Could not find ${label} "${host}". Check the spelling and try again.`);
    }
    for (const entry of addresses) {
      if (isPrivateOrLocalIp(entry.address)) {
        throw new Error(
          `${label} "${host}" resolves to a private or local network address, which is not allowed.`
        );
      }
    }
  }

  return host;
}

export function validateImapPort(port: number): number {
  if (!Number.isInteger(port) || port !== 993) {
    throw new Error("IMAP port must be 993 (TLS is required).");
  }
  return port;
}

export function validateSmtpPort(port: number): number {
  if (!Number.isInteger(port) || (port !== 465 && port !== 587)) {
    throw new Error("SMTP port must be 465 or 587 (TLS is required).");
  }
  return port;
}

/**
 * Scrubs any known secret strings from an error message so they are never logged,
 * stored in DB, or returned to the browser.
 */
export function scrubSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join("[redacted]");
    }
  }
  // Also scrub Bearer tokens or basic auth strings if present
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [redacted]");
  return out;
}

/**
 * Builds an RFC 2822 / MIME message buffer (CRLF line endings) preserving UTF-8,
 * attachments, Message-ID, In-Reply-To, References, List-Unsubscribe, and
 * X-MEC-ONE-Outbound headers. Used by Gmail API and Microsoft Graph MIME sends.
 */
export async function buildRawMimeMessage(
  payload: OutboundEmailPayload,
  fromHeader: string,
  rfcMessageId: string
): Promise<Buffer> {
  const headers: Record<string, string> = {
    "X-MEC-ONE-Outbound": "1",
  };
  if (payload.stopUrl) {
    headers["List-Unsubscribe"] = `<${payload.stopUrl}>`;
  }

  const mailOptions: SendMailOptions = {
    from: fromHeader,
    to: payload.to,
    subject: payload.subject,
    text: payload.bodyText,
    html: payload.bodyHtml ?? undefined,
    messageId: rfcMessageId,
    inReplyTo: payload.inReplyTo ?? undefined,
    references: payload.references ?? undefined,
    headers,
    attachments: payload.attachment
      ? [
          {
            filename: payload.attachment.filename,
            content: payload.attachment.buffer,
            contentType: payload.attachment.contentType,
          },
        ]
      : undefined,
  };

  const transport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });

  const info = await transport.sendMail(mailOptions);
  if (Buffer.isBuffer(info.message)) {
    return info.message;
  }
  return Buffer.from(String(info.message ?? ""), "utf8");
}
