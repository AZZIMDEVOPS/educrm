import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

/**
 * Reads the 32-byte (64 hex chars) AES-256-GCM key from the environment.
 * The key must NEVER be stored in code, git, or the uploads folder.
 */
function getEncryptionKey(): Buffer {
  const hex = process.env.FILE_ENCRYPTION_KEY?.trim();
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      "FILE_ENCRYPTION_KEY must be set as a 64-character hex string (32 bytes) in the environment."
    );
  }
  return Buffer.from(hex, "hex");
}

export interface EncryptedPayload {
  ciphertext: Buffer;
  ivHex: string;
  authTagHex: string;
}

export function encryptBuffer(plaintext: Buffer): EncryptedPayload {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext,
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
  };
}

export function decryptBuffer(
  ciphertext: Buffer,
  ivHex: string,
  authTagHex: string
): Buffer {
  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptString(plaintext: string): string {
  const { ciphertext, ivHex, authTagHex } = encryptBuffer(Buffer.from(plaintext, "utf8"));
  return `${ivHex}:${authTagHex}:${ciphertext.toString("base64")}`;
}

export function decryptString(packed: string): string {
  const parts = packed.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted string format");
  }
  const [ivHex, authTagHex, b64] = parts;
  return decryptBuffer(Buffer.from(b64, "base64"), ivHex, authTagHex).toString("utf8");
}
