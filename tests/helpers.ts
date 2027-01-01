import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { grades, intakes, users } from "../src/db/schema";
import type { UserRole } from "../src/server/auth/rbac";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";

export const randomPhone = () => `07${crypto.randomInt(10000000, 99999999)}`;

export async function actorFor(role: UserRole): Promise<SessionUser> {
  const [u] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, role), eq(users.status, "active")))
    .orderBy(asc(users.createdAt))
    .limit(1);
  assert.ok(u, `seeded ${role} expected`);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role,
    sectionSlugs: u.sectionSlugs ?? [],
    totpEnabled: u.totpEnabled,
    sessionId: crypto.randomUUID(),
    twoFactorVerified: true,
  };
}

/** Another active user with an owner's role, to act as "not my family". */
export async function otherOfficer(ownerId: string | null): Promise<SessionUser> {
  const rows = await db
    .select()
    .from(users)
    .where(and(inArray(users.role, ["admissions_officer"]), eq(users.status, "active")));
  const u = rows.find((r) => r.id !== ownerId);
  assert.ok(u, "a second officer expected");
  return { ...(await actorFor("admissions_officer")), id: u.id, name: u.name, email: u.email };
}

export async function makeFamily(
  actor: SessionUser,
  extra: {
    guardianName?: string;
    guardianEmail?: string;
    childName?: string;
    notes?: string;
    attachToFamilyId?: string;
  } = {}
) {
  const [grade] = await db.select().from(grades).where(eq(grades.isActive, true)).limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isActive, true)).limit(1);
  return createEnquiry(
    {
      channel: "telephone",
      phone: randomPhone(),
      guardianName: "Test Parent Kamau",
      childName: "Test Child Kamau",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
      ...extra,
    },
    actor
  );
}
