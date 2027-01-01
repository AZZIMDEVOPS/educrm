import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";

/**
 * People who may get real email while PREMIUM EDUCATIONAL INSTITUTION CRM is being tested. Their addresses are added to
 * EMAIL_ALLOWLIST from the server. The list does nothing in production.
 */
const SETTING_KEY = "tester_emails";
const MAX_TESTERS = 25;

const addressSchema = z.string().trim().toLowerCase().max(254).email();
const storedSchema = z.object({ addresses: z.array(z.string()) });

export class TesterEmailError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = "TesterEmailError";
  }
}

/** Anything stored that is not one plain address is left out, so it can never widen the list. */
function readAddresses(value: unknown): string[] {
  const stored = storedSchema.safeParse(value);
  if (!stored.success) return [];
  return stored.data.addresses.flatMap((a) => addressSchema.safeParse(a).data ?? []);
}

export async function getTesterEmails(): Promise<string[]> {
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, SETTING_KEY));
  return readAddresses(row?.value);
}

async function changeTesterEmails(
  actor: SessionUser,
  action: "tester_email.added" | "tester_email.removed",
  change: (current: string[]) => string[]
): Promise<string[]> {
  if (actor.role !== "super_admin") {
    throw new TesterEmailError("Only a Super Admin can change the tester emails.", 403);
  }
  const { before, after } = await db.transaction(async (tx) => {
    await tx
      .insert(systemSettings)
      .values({
        key: SETTING_KEY,
        value: { addresses: [] },
        description: "Addresses that may get real email while PREMIUM EDUCATIONAL INSTITUTION CRM is being tested",
      })
      .onConflictDoNothing();
    // The lock keeps two people's changes from overwriting each other.
    const [row] = await tx
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, SETTING_KEY))
      .for("update");
    const current = readAddresses(row.value);
    const next = change(current);
    await tx
      .update(systemSettings)
      .set({ value: { addresses: next }, updatedBy: actor.id, updatedAt: new Date() })
      .where(eq(systemSettings.key, SETTING_KEY));
    return { before: current, after: next };
  });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action,
    entityType: "system_setting",
    entityId: SETTING_KEY,
    beforeJson: { addresses: before },
    afterJson: { addresses: after },
  });
  return after;
}

export async function addTesterEmail(rawEmail: string, actor: SessionUser): Promise<string[]> {
  return changeTesterEmails(actor, "tester_email.added", (current) => {
    const parsed = addressSchema.safeParse(rawEmail);
    if (!parsed.success) {
      throw new TesterEmailError("Enter one full email address, such as name@example.com.");
    }
    if (current.includes(parsed.data)) {
      throw new TesterEmailError("That address is already on the list.");
    }
    if (current.length >= MAX_TESTERS) {
      throw new TesterEmailError(`The list can hold ${MAX_TESTERS} addresses. Remove one first.`);
    }
    return [...current, parsed.data];
  });
}

export async function removeTesterEmail(rawEmail: string, actor: SessionUser): Promise<string[]> {
  const email = rawEmail.trim().toLowerCase();
  return changeTesterEmails(actor, "tester_email.removed", (current) => {
    if (!current.includes(email)) {
      throw new TesterEmailError("That address is no longer on the list.", 404);
    }
    return current.filter((a) => a !== email);
  });
}
