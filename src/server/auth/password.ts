import crypto from "node:crypto";

const KEY_LEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

const COMMON_WEAK_PASSWORDS = new Set([
  "password123",
  "password1234",
  "password123!",
  "1234567890",
  "123456789012",
  "qwertyuiop",
  "qwerty1234!",
  "admin12345",
  "admin@12345",
  "mecone1234",
  "moi1234567",
  "moieducentre",
  "moieducentre1",
  "moieducentre2027",
  "welcome123",
  "welcome@123",
  "letmein123",
  "changeme123!",
]);

export function validatePasswordPolicy(password: string): string | null {
  if (password.length < 10) {
    return "Password must be at least 10 characters long.";
  }
  if (password.length > 128) {
    return "Password must be 128 characters or fewer.";
  }
  if (!/[a-z]/.test(password)) {
    return "Password must include at least one lowercase letter.";
  }
  if (!/[A-Z]/.test(password)) {
    return "Password must include at least one uppercase letter.";
  }
  if (!/[0-9]/.test(password)) {
    return "Password must include at least one number.";
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return "Password must include at least one special character (for example ! @ # $ % & *).";
  }
  const low = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(low) || low.includes("password")) {
    return "This password is too common. Choose a stronger, unique password.";
  }
  return null;
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");
    crypto.scrypt(
      password,
      salt,
      KEY_LEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) return reject(err);
        resolve(`scrypt$${salt}$${derivedKey.toString("hex")}`);
      }
    );
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const parts = storedHash.split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") {
      return resolve(false);
    }
    const [, salt, hashHex] = parts;
    const expected = Buffer.from(hashHex, "hex");
    crypto.scrypt(
      password,
      salt,
      expected.length,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) return reject(err);
        if (derivedKey.length !== expected.length) return resolve(false);
        resolve(crypto.timingSafeEqual(derivedKey, expected));
      }
    );
  });
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}
