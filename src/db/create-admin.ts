import "./load-env";
import crypto from "node:crypto";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { and, eq } from "drizzle-orm";
import { db, pool } from "./index";
import { auditLogs, users } from "./schema";
import { hashPassword, validatePasswordPolicy } from "../server/auth/password";

/**
 * Safe bootstrap CLI to create the first Super Admin on staging or production.
 * Usage:
 *   Interactive:      npm run db:create-admin
 *   Non-interactive:  ADMIN_NAME="..." ADMIN_EMAIL="..." ADMIN_PASSWORD="..." npm run db:create-admin
 *   Auto-password:    ADMIN_NAME="..." ADMIN_EMAIL="..." npm run db:create-admin -- --generate-password
 */
async function createAdmin() {
  const force = process.argv.includes("--force");
  const generatePassword = process.argv.includes("--generate-password");

  const existingAdmins = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.status, "active")));

  if (existingAdmins.length > 0 && !force) {
    throw new Error(
      `An active Super Admin already exists (${existingAdmins[0].email}). Pass --force to create an additional Super Admin.`
    );
  }

  let name = process.env.ADMIN_NAME?.trim() ?? "";
  let email = process.env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  let password = process.env.ADMIN_PASSWORD ?? "";
  let generated = false;

  if (!name || !email || (!password && !generatePassword)) {
    const rl = readline.createInterface({ input, output });
    try {
      if (!name) name = (await rl.question("Super Admin full name: ")).trim();
      if (!email) email = (await rl.question("Super Admin email: ")).trim().toLowerCase();
      if (!password && !generatePassword) {
        password = await rl.question(
          "Password (min 10 chars, leave blank to generate a strong random password): "
        );
      }
    } finally {
      rl.close();
    }
  }

  if (!name || name.length < 2) {
    throw new Error("A valid full name is required.");
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("A valid email address is required.");
  }

  if (!password) {
    password = crypto.randomBytes(18).toString("base64url");
    generated = true;
  }

  const policyError = validatePasswordPolicy(password);
  if (policyError) {
    throw new Error(policyError);
  }

  const [existingByEmail] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (existingByEmail) {
    throw new Error(`A user with email ${email} already exists.`);
  }

  const passwordHash = await hashPassword(password);
  const [created] = await db
    .insert(users)
    .values({
      name,
      email,
      passwordHash,
      role: "super_admin",
      status: "active",
      sectionSlugs: ["pre-school", "primary", "junior", "senior"],
      totpEnabled: false,
    })
    .returning({ id: users.id, name: users.name, email: users.email });

  await db.insert(auditLogs).values({
    userId: created.id,
    userEmail: created.email,
    userRole: "super_admin",
    action: "user.bootstrap_admin",
    entityType: "user",
    entityId: created.id,
    afterJson: { name: created.name, email: created.email, role: "super_admin" },
  });

  console.log(`\nCreated Super Admin: ${created.name} <${created.email}>`);
  if (generated) {
    console.log(`One-time password (save in password manager now): ${password}`);
  }
  console.log("Mandatory TOTP 2FA setup will be required on first sign-in.\n");
}

createAdmin()
  .catch((err) => {
    console.error("Failed to create Super Admin:", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(async () => {
    await pool.end();
  });
