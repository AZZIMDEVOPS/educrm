import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";

const ISSUER = "PREMIUM EDUCATIONAL INSTITUTION CRM";

export interface TotpSetupPayload {
  secretBase32: string;
  encryptedSecret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

export async function generateTotpSetup(userEmail: string): Promise<TotpSetupPayload> {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: ISSUER,
    label: userEmail,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret,
  });

  const otpauthUrl = totp.toString();
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, {
    width: 220,
    margin: 2,
    color: { dark: "#1D1D1F", light: "#FFFFFF" },
  });

  return {
    secretBase32: secret.base32,
    encryptedSecret: encryptString(secret.base32),
    otpauthUrl,
    qrDataUrl,
  };
}

export function verifyTotpCode(encryptedSecret: string, code: string): boolean {
  const cleaned = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned)) return false;

  const secretBase32 = decryptString(encryptedSecret);
  const totp = new OTPAuth.TOTP({
    issuer: ISSUER,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });

  const delta = totp.validate({ token: cleaned, window: 1 });
  return delta !== null;
}
