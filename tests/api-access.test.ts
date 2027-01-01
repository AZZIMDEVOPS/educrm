import "../src/db/load-env";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  applications,
  families,
  grades,
  intakes,
  sessions,
  users,
} from "../src/db/schema";
import { generateSecureToken, hashToken } from "../src/server/auth/password";
import { createEnquiry } from "../src/server/services/enquiry-service";
import type { SessionUser } from "../src/server/auth/session";

const PORT = 3099;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let serverProc: ChildProcess | null = null;
const createdSessionIds: string[] = [];
const createdFamilyIds: string[] = [];
const cookieByRole = new Map<string, string>();
let officer1!: typeof users.$inferSelect;
let officer2!: typeof users.$inferSelect;
let testPhone!: string;
let assignedFamilyId!: string;
let unassignedFamilyId!: string;
let otherOfficerFamilyId!: string;

async function createTestSessionCookie(userId: string): Promise<string> {
  const rawToken = generateSecureToken(32);
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const [row] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash,
      twoFactorVerified: true,
      lastActiveAt: now,
      expiresAt: new Date(now.getTime() + 3600_000),
    })
    .returning({ id: sessions.id });
  createdSessionIds.push(row.id);
  return `mec_one_session=${rawToken}`;
}

async function waitForServer(url: string, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for local Next.js server on port " + PORT);
}

before(async () => {
  const activeUsers = await db
    .select()
    .from(users)
    .where(eq(users.status, "active"));

  const byRole = (role: string) => activeUsers.find((u) => u.role === role);
  const officers = activeUsers.filter((u) => u.role === "admissions_officer");
  const admin = byRole("super_admin");
  const hoa = byRole("head_of_admissions");
  const marketing = byRole("marketing");
  const leadership = byRole("leadership");
  const frontOffice = byRole("front_office");

  assert.ok(
    admin && hoa && officers.length >= 2 && marketing && leadership && frontOffice,
    "Seed accounts for all 6 roles must exist"
  );
  officer1 = officers[0];
  officer2 = officers[1];

  // Ensure admin & hoa have totpEnabled true in session check (only needed if mandatory 2FA checks user.totpEnabled)
  // Note: getSessionUser rejects mandatory 2FA roles if user.totpEnabled === false, so we test via session cookies
  // for non-2FA roles AND temporarily set totpEnabled=true if needed on a clone or check all roles cleanly.
  cookieByRole.set("admissions_officer", await createTestSessionCookie(officer1.id));
  cookieByRole.set("marketing", await createTestSessionCookie(marketing.id));
  cookieByRole.set("leadership", await createTestSessionCookie(leadership.id));
  cookieByRole.set("front_office", await createTestSessionCookie(frontOffice.id));

  // Create dedicated temp active super_admin and head_of_admissions with totpEnabled=true for clean HTTP tests
  const stamp = Date.now();
  const [tmpAdmin] = await db
    .insert(users)
    .values({
      name: "HTTP Test Admin",
      email: `http-admin-${stamp}@mec-test.local`,
      role: "super_admin",
      status: "active",
      totpEnabled: true,
    })
    .returning();
  const [tmpHoa] = await db
    .insert(users)
    .values({
      name: "HTTP Test HoA",
      email: `http-hoa-${stamp}@mec-test.local`,
      role: "head_of_admissions",
      status: "active",
      totpEnabled: true,
    })
    .returning();
  cookieByRole.set("super_admin", await createTestSessionCookie(tmpAdmin.id));
  cookieByRole.set("head_of_admissions", await createTestSessionCookie(tmpHoa.id));

  // Create 3 test families: assigned to officer1, unassigned, and assigned to officer2
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const adminActor: SessionUser = {
    id: tmpAdmin.id,
    name: tmpAdmin.name,
    email: tmpAdmin.email,
    role: "super_admin",
    sectionSlugs: [],
    totpEnabled: true,
    sessionId: "test",
    twoFactorVerified: true,
  };

  const digits = String(stamp).slice(-7);
  testPhone = `075${digits}`;

  const f1 = await createEnquiry(
    {
      channel: "telephone",
      phone: testPhone,
      guardianName: "HTTP Assigned Guardian",
      estate: "Kilimani",
      childName: "HTTP Child One",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    adminActor
  );
  assignedFamilyId = f1.familyId;
  createdFamilyIds.push(assignedFamilyId);
  await db
    .update(families)
    .set({ ownerId: officer1.id })
    .where(eq(families.id, assignedFamilyId));
  await db
    .update(applications)
    .set({ ownerId: officer1.id })
    .where(eq(applications.familyId, assignedFamilyId));

  const f2 = await createEnquiry(
    {
      channel: "telephone",
      phone: `076${digits}`,
      guardianName: "HTTP Unassigned Guardian",
      childName: "HTTP Child Two",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    adminActor
  );
  unassignedFamilyId = f2.familyId;
  createdFamilyIds.push(unassignedFamilyId);
  await db
    .update(families)
    .set({ ownerId: null })
    .where(eq(families.id, unassignedFamilyId));
  await db
    .update(applications)
    .set({ ownerId: null })
    .where(eq(applications.familyId, unassignedFamilyId));

  const f3 = await createEnquiry(
    {
      channel: "telephone",
      phone: `077${digits}`,
      guardianName: "HTTP Other Officer Guardian",
      childName: "HTTP Child Three",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    adminActor
  );
  otherOfficerFamilyId = f3.familyId;
  createdFamilyIds.push(otherOfficerFamilyId);
  await db
    .update(families)
    .set({ ownerId: officer2.id })
    .where(eq(families.id, otherOfficerFamilyId));
  await db
    .update(applications)
    .set({ ownerId: officer2.id })
    .where(eq(applications.familyId, otherOfficerFamilyId));

  // Spawn local Next.js server on port 3099
  serverProc = spawn("npx", ["next", "start", "-p", String(PORT), "-H", "127.0.0.1"], {
    shell: process.platform === "win32",
    stdio: "ignore",
    env: { ...process.env, NODE_ENV: "production" },
  });
  await waitForServer(`${BASE_URL}/api/health`);
});

after(async () => {
  if (serverProc) {
    serverProc.kill();
    serverProc = null;
  }
  if (createdSessionIds.length > 0) {
    await db.delete(sessions).where(inArray(sessions.id, createdSessionIds));
  }
  for (const id of createdFamilyIds) {
    await db
      .update(families)
      .set({ status: "anonymised" })
      .where(eq(families.id, id));
  }
  await pool.end();
});

test("POST /api/enquiries/match enforces masking for Marketing and Front Office, full details for admissions roles, and 403 for Leadership", async () => {
  // Roles that see full details
  for (const role of ["super_admin", "head_of_admissions", "admissions_officer"]) {
    const res = await fetch(`${BASE_URL}/api/enquiries/match`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieByRole.get(role)!,
      },
      body: JSON.stringify({ phone: testPhone }),
    });
    assert.equal(res.status, 200, `${role} should get 200 from /api/enquiries/match`);
    const data = await res.json();
    assert.equal(data.matches.length, 1);
    assert.equal(data.matches[0].redactedForFrontOffice, false);
    assert.ok(data.matches[0].displayName, `${role} should see displayName`);
  }

  // Roles that MUST receive masked results (owner only, no personal/child details)
  for (const role of ["marketing", "front_office"]) {
    const res = await fetch(`${BASE_URL}/api/enquiries/match`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieByRole.get(role)!,
      },
      body: JSON.stringify({ phone: testPhone }),
    });
    assert.equal(res.status, 200, `${role} should get 200 from /api/enquiries/match`);
    const data = await res.json();
    assert.equal(data.matches.length, 1);
    assert.equal(data.matches[0].redactedForFrontOffice, true);
    assert.equal(data.matches[0].displayName, null, `${role} must not see displayName`);
    assert.equal(data.matches[0].guardianSummary, null, `${role} must not see guardianSummary`);
    assert.deepEqual(data.matches[0].childrenSummary, [], `${role} must not see childrenSummary`);
    assert.equal(data.matches[0].familyId, assignedFamilyId, `${role} still gets familyId for Same family`);
    assert.ok(data.matches[0].ownerName, `${role} sees owner name`);
  }

  // Leadership gets 403 from BOTH /api/enquiries/match and /api/families
  const leadMatch = await fetch(`${BASE_URL}/api/enquiries/match`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookieByRole.get("leadership")!,
    },
    body: JSON.stringify({ phone: testPhone }),
  });
  assert.equal(leadMatch.status, 403, "Leadership must get 403 from /api/enquiries/match");

  const leadFams = await fetch(`${BASE_URL}/api/families`, {
    headers: { Cookie: cookieByRole.get("leadership")! },
  });
  assert.equal(leadFams.status, 403, "Leadership must get 403 from /api/families");
});

test("Admissions Officer can open assigned and unassigned families, and is refused another officer's family via API and direct page link", async () => {
  const officerCookie = cookieByRole.get("admissions_officer")!;

  // 1. Assigned family: 200 API & 200 page
  const assignedApi = await fetch(`${BASE_URL}/api/families/${assignedFamilyId}`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(assignedApi.status, 200);
  const assignedJson = await assignedApi.json();
  assert.equal(assignedJson.permissions.canEdit, true);

  const assignedPage = await fetch(`${BASE_URL}/families/${assignedFamilyId}`, {
    headers: { Cookie: officerCookie },
    redirect: "manual",
  });
  assert.equal(assignedPage.status, 200);

  // 2. Unassigned family: 200 API (view-only + stop-all) & 200 page
  const unassignedApi = await fetch(`${BASE_URL}/api/families/${unassignedFamilyId}`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(unassignedApi.status, 200);
  const unassignedJson = await unassignedApi.json();
  assert.equal(unassignedJson.permissions.isUnassignedViewOnly, true);
  assert.equal(unassignedJson.permissions.canEdit, false);
  assert.equal(unassignedJson.permissions.canRecordStop, true);

  const unassignedPage = await fetch(`${BASE_URL}/families/${unassignedFamilyId}`, {
    headers: { Cookie: officerCookie },
    redirect: "manual",
  });
  assert.equal(unassignedPage.status, 200);

  // 3. Another officer's family: 403 API & redirect (refused) on direct page link
  const otherApi = await fetch(`${BASE_URL}/api/families/${otherOfficerFamilyId}`, {
    headers: { Cookie: officerCookie },
  });
  assert.equal(otherApi.status, 403, "Officer must get 403 on another officer's family via API");

  const otherPage = await fetch(`${BASE_URL}/families/${otherOfficerFamilyId}`, {
    headers: { Cookie: officerCookie },
    redirect: "manual",
  });
  assert.ok(
    otherPage.status === 307 || otherPage.status === 302 || otherPage.status === 403,
    `Expected redirect/403 on direct link to another officer's family, got ${otherPage.status}`
  );
  assert.ok(
    otherPage.headers.get("location")?.includes("/my-day"),
    "Direct link to another officer's family should redirect to /my-day"
  );
});
