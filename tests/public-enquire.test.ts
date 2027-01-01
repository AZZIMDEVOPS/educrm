import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { db, pool } from "../src/db";
import {
  activities,
  applications,
  children,
  consents,
  families,
  grades,
  guardians,
  intakes,
  sections,
  tasks,
  touches,
  users,
} from "../src/db/schema";
import { normalisePhone } from "../src/lib/format";
import {
  deletePublicDraft,
  finalizeAbandonedDraftConsents,
  getPublicEnquireMeta,
  hashDraftToken,
  savePublicDraft,
  submitPublicEnquiry,
} from "../src/server/services/public-enquire-service";
import {
  generateAltchaChallenge,
  verifyAltchaPayload,
} from "../src/server/security/altcha";
import {
  checkPublicRateLimit,
  getRealClientIp,
  resetPublicRateLimits,
} from "../src/server/security/rate-limit";

function randToken() {
  return crypto.randomBytes(24).toString("hex");
}

function randKePhone() {
  return `07${crypto.randomInt(10000000, 99999999)}`;
}

async function cleanupByReference(reference: string) {
  const [app] = await db
    .select({ id: applications.id, familyId: applications.familyId })
    .from(applications)
    .where(eq(applications.reference, reference))
    .limit(1);
  if (!app) return;
  // Cannot delete families that have immutable consent rows (trigger blocks DELETE on consents),
  // so mark test family anonymised/cleanup only if no consent rows exist.
  const [c] = await db
    .select({ id: consents.id })
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, app.familyId))
    .limit(1);
  if (!c) {
    await db.delete(families).where(eq(families.id, app.familyId));
  }
}

test("Phone normalisation accepts Kenyan and international numbers and rejects invalid ones", () => {
  assert.equal(normalisePhone("0700 000 318"), "+254700000318");
  assert.equal(normalisePhone("0110-123-456"), "+254110123456");
  assert.equal(normalisePhone("254700000318"), "+254700000318");
  assert.equal(normalisePhone("+254 700 000 318"), "+254700000318");
  assert.equal(normalisePhone("+44 7700 900123"), "+447700900123");
  assert.equal(normalisePhone("0044 7700 900123"), "+447700900123");
  assert.equal(normalisePhone("+1 (202) 555-0199"), "+12025550199");

  assert.equal(normalisePhone("0700 000 31"), null);
  assert.equal(normalisePhone("+254012345678"), null);
  assert.equal(normalisePhone("not a phone"), null);
  assert.equal(normalisePhone("+123"), null);
});

test("Consent rules: nothing saved before tick; unticking deletes only what that draft created", async () => {
  const token = randToken();
  const phone = randKePhone();

  await assert.rejects(
    () =>
      savePublicDraft({
        draftToken: token,
        admissionsConsent: false,
        name: "Test Parent Untick",
        phone,
      }),
    /consent/i
  );

  // Tick and save part-finished draft (no section yet)
  const saved = await savePublicDraft({
    draftToken: token,
    admissionsConsent: true,
    name: "Test Parent Untick",
    phone,
  });
  assert.equal(saved.saved, true);
  assert.ok(saved.reference.startsWith("MEC-"));

  // Verify it is assigned to Head of Admissions (or Super Admin fallback) and has clock running
  const [appBefore] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(token)))
    .limit(1);
  assert.ok(appBefore);
  assert.equal(appBefore.isPartFinished, true);
  assert.equal(appBefore.stage, "new");
  assert.equal(appBefore.sectionId, null);
  assert.ok(appBefore.firstResponseDueAt, "Response clock must be running on part-finished draft");
  assert.ok(appBefore.ownerId, "Owner must be assigned even without section");

  const [owner] = await db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, appBefore.ownerId!))
    .limit(1);
  assert.ok(
    owner && (owner.role === "head_of_admissions" || owner.role === "super_admin"),
    `Expected HoA or Super Admin when section unknown, got ${owner?.role}`
  );

  // Untick "I agree" -> deletes the draft and the draft-created family
  const del = await deletePublicDraft(token);
  assert.equal(del.deleted, true);

  const [appAfter] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(token)))
    .limit(1);
  assert.equal(appAfter, undefined);
});

test("Part-save then finish creates 1 enquiry, double Send is idempotent, and 'another child' attaches safely", async () => {
  const [priSec] = await db
    .select()
    .from(sections)
    .where(eq(sections.slug, "primary"))
    .limit(1);
  const [grade] = await db
    .select()
    .from(grades)
    .where(eq(grades.sectionId, priSec.id))
    .limit(1);
  const [intake] = await db.select().from(intakes).limit(1);

  const token1 = randToken();
  const phone = randKePhone();

  // 1. Part-finished save
  const draftRes = await savePublicDraft({
    draftToken: token1,
    admissionsConsent: true,
    name: "Amina Ochieng",
    phone,
    attribution: {
      utmSource: "facebook",
      utmMedium: "paid_social",
      utmCampaign: "term2_2027",
      utmContent: "carousel_1",
      utmTerm: "nairobi_west",
      fbclid: "fb_test_123",
      referrerUrl: "https://facebook.com/ads",
      landingPage: "/enquire?name=should_be_stripped",
    },
  });

  // 2. Finish & Send
  const submit1 = await submitPublicEnquiry({
    draftToken: token1,
    admissionsConsent: true,
    newsConsent: true,
    name: "Amina Ochieng",
    phone,
    replyPreference: "call",
    sectionSlug: "primary",
    curriculum: "cbc",
    childName: "Kobe",
    gradeValue: grade.id,
    intakeValue: intake.id,
    referralCode: "UNKNOWN-CODE-99",
    message: "Do you have school transport from Langata?",
  });

  assert.ok(submit1.reference.startsWith(`MEC-${intake.year}-`), `Expected intake year ${intake.year} in reference, got ${submit1.reference}`);
  assert.ok(submit1.sameFamilyToken.length > 20);

  // Verify it is still the exact same single application (no duplicate created when year updated)
  const appsForToken1 = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(token1)));
  assert.equal(appsForToken1.length, 1);

  // 3. Double Send with same draftToken returns exact same reference, creates no second app
  const submit1Again = await submitPublicEnquiry({
    draftToken: token1,
    admissionsConsent: true,
    newsConsent: true,
    name: "Amina Ochieng",
    phone,
    replyPreference: "call",
    sectionSlug: "primary",
    childName: "Kobe",
    gradeValue: grade.id,
    intakeValue: intake.id,
  });
  assert.equal(submit1Again.reference, submit1.reference);

  const [app1] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, submit1.reference))
    .limit(1);
  assert.ok(app1);
  assert.equal(app1.isPartFinished, false);
  assert.equal(app1.referralCodeRaw, "UNKNOWN-CODE-99");
  assert.equal(app1.firstChannel, "website");

  // Verify attribution captured and landingPage stripped of query params
  const [touch1] = await db
    .select()
    .from(touches)
    .where(eq(touches.applicationId, app1.id))
    .limit(1);
  assert.equal(touch1.utmSource, "facebook");
  assert.equal(touch1.utmTerm, "nairobi_west");
  assert.equal(touch1.clickId, "fbclid:fb_test_123");
  assert.equal(touch1.landingPage, "/enquire");

  // Verify 2 consent ledger rows (admissions + news)
  const famConsents = await db
    .select()
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, app1.familyId));
  assert.equal(famConsents.length, 2);

  // 4. "Enquire for another child" attaches to same family; unticking it NEVER deletes family or child 1
  const token2 = randToken();
  await savePublicDraft({
    draftToken: token2,
    sameFamilyToken: submit1.sameFamilyToken,
    admissionsConsent: true,
    name: "Amina Ochieng",
    phone,
    childName: "Nia",
  });

  const del2 = await deletePublicDraft(token2);
  assert.equal(del2.deleted, true);

  // First child's enquiry and family MUST still exist!
  const [stillThere] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, app1.id))
    .limit(1);
  assert.ok(stillThere, "Unticking second child draft must never delete first child's enquiry");

  // 5. Known family check: a fresh tab with the same phone flags possibleDuplicateFamilyId
  //    and NEVER reveals the match to the parent
  const token3 = randToken();
  const submit3 = await submitPublicEnquiry({
    draftToken: token3,
    admissionsConsent: true,
    newsConsent: false,
    name: "Amina Ochieng",
    phone,
    replyPreference: "call",
    sectionSlug: "primary",
    childName: "Sana",
    gradeValue: grade.id,
    intakeValue: intake.id,
  });
  assert.deepEqual(Object.keys(submit3).sort(), ["reference", "sameFamilyToken"]);

  const [app3] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, submit3.reference))
    .limit(1);
  assert.equal(app3.possibleDuplicateFamilyId, app1.familyId);
  assert.notEqual(app3.familyId, app1.familyId, "Must never auto-merge families");
});

test("Abandoned draft idle >= 30 minutes commits admissions consent only and locks against deletion", async () => {
  const token = randToken();
  const phone = randKePhone();

  const res = await savePublicDraft({
    draftToken: token,
    admissionsConsent: true,
    newsConsent: true, // unsent form: news consent must NOT be recorded!
    name: "Abandoned Draft Parent",
    phone,
  });

  const [draftApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, res.reference))
    .limit(1);
  assert.ok(draftApp);
  const originalConsentAt = draftApp.draftConsentAt!;
  assert.ok(originalConsentAt);

  // Simulate 31 minutes passing
  const future = new Date(Date.now() + 31 * 60 * 1000);
  const committedCount = await finalizeAbandonedDraftConsents(future);
  assert.ok(committedCount >= 1);

  const [afterApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, draftApp.id))
    .limit(1);
  assert.equal(afterApp.isPartFinished, true, "Must remain Part finished");
  assert.ok(afterApp.draftConsentCommittedAt, "Must mark consent committed");

  const ledgerRows = await db
    .select()
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, draftApp.familyId));
  assert.equal(ledgerRows.length, 1, "Must record admissions consent ONLY (never news on unsent draft)");
  assert.equal(ledgerRows[0].consents.purpose, "admissions_service");
  assert.equal(ledgerRows[0].consents.channel, "website");
  assert.equal(
    ledgerRows[0].consents.createdAt.getTime(),
    originalConsentAt.getTime(),
    "Ledger timestamp must match original time parent ticked I agree"
  );

  // After 30-min commitment, unticking MUST NOT delete it
  const delAttempt = await deletePublicDraft(token, future);
  assert.equal(delAttempt.deleted, false);
  assert.equal(delAttempt.reason, "locked");

  const [stillExists] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, draftApp.id))
    .limit(1);
  assert.ok(stillExists);
});

test("ALTCHA challenge verifies once and blocks replay; rate limit uses real visitor IP from Nginx", async () => {
  const challenge = await generateAltchaChallenge();
  const solved = await solveChallenge({
    challenge,
    deriveKey,
  });
  assert.ok(solved, "ALTCHA challenge should solve");

  const payload = Buffer.from(
    JSON.stringify({
      challenge,
      solution: solved,
    })
  ).toString("base64");

  assert.equal(await verifyAltchaPayload(payload), true);
  assert.equal(await verifyAltchaPayload(payload), false, "Replay of same ALTCHA payload must fail");

  // Real IP extraction from Nginx headers
  const req1 = new Request("https://mecone.example.com/api/public/enquire/draft", {
    headers: {
      "x-real-ip": "102.215.32.10",
      "x-forwarded-for": "102.215.32.10, 127.0.0.1",
    },
  });
  assert.equal(getRealClientIp(req1), "102.215.32.10");

  const req2 = new Request("https://mecone.example.com/api/public/enquire/draft", {
    headers: {
      "x-forwarded-for": "197.232.14.5, 172.18.0.1",
    },
  });
  assert.equal(getRealClientIp(req2), "197.232.14.5");

  // Rate limit enforcement
  resetPublicRateLimits();
  assert.equal(checkPublicRateLimit("draft", "102.215.32.10", 2).allowed, true);
  assert.equal(checkPublicRateLimit("draft", "102.215.32.10", 2).allowed, true);
  assert.equal(checkPublicRateLimit("draft", "102.215.32.10", 2).allowed, false);
  // Different visitor IP is unaffected
  assert.equal(checkPublicRateLimit("draft", "102.215.32.11", 2).allowed, true);
  resetPublicRateLimits();
});

test("Parallel double Send creates exactly 1 application, 1 activity, 1 admissions + 1 news consent, 1 touch, 1 task, and full notice wording", async () => {
  const token = randToken();
  const phone = randKePhone();
  const payload = {
    draftToken: token,
    admissionsConsent: true,
    newsConsent: true,
    name: "Parallel Submit Parent",
    phone,
    replyPreference: "call" as const,
    sectionSlug: "primary",
    curriculum: "cbc",
    childName: "Tamu",
    gradeValue: "Not sure yet",
    intakeValue: "Not sure yet",
    message: "Can we visit next week?",
    attribution: {
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "admissions_2027",
    },
  };

  // Fire two identical submit requests at the exact same moment
  const [resA, resB] = await Promise.all([
    submitPublicEnquiry(payload),
    submitPublicEnquiry(payload),
  ]);

  assert.equal(resA.reference, resB.reference);
  assert.match(resA.reference, /^MEC-\d{4}-\d{4}$/);

  const appRows = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(token)));
  assert.equal(appRows.length, 1, "Must create exactly 1 application");
  const app = appRows[0];
  assert.equal(app.isPartFinished, false);
  assert.equal(app.gradeNotSure, true, "Must record gradeNotSure");
  assert.equal(app.intakeNotSure, true, "Must record intakeNotSure");

  const [actRows, consentRows, touchRows, taskRows] = await Promise.all([
    db.select().from(activities).where(eq(activities.applicationId, app.id)),
    db
      .select()
      .from(consents)
      .innerJoin(guardians, eq(guardians.id, consents.guardianId))
      .where(eq(guardians.familyId, app.familyId)),
    db.select().from(touches).where(eq(touches.applicationId, app.id)),
    db.select().from(tasks).where(eq(tasks.applicationId, app.id)),
  ]);

  assert.equal(actRows.length, 1, "Must record exactly 1 activity (not duplicated)");
  assert.equal(actRows[0].summary, "Website enquiry sent");
  assert.equal(actRows[0].body, "Can we visit next week?");

  const admissionsConsents = consentRows.filter(
    (c) => c.consents.purpose === "admissions_service"
  );
  const newsConsents = consentRows.filter((c) => c.consents.purpose === "marketing");
  assert.equal(admissionsConsents.length, 1, "Must record exactly 1 admissions consent");
  assert.equal(newsConsents.length, 1, "Must record exactly 1 news consent");
  assert.equal(admissionsConsents[0].consents.wordingVersion, "web-admissions-v2");
  assert.match(
    admissionsConsents[0].consents.wordingText,
    /keep enquiries that do not lead to a place for 6 months, then delete them/i,
    "Consent ledger must include the full 6-month retention and deletion paragraph"
  );

  // Verify Settings grades & retention period exposed to /enquire
  const meta = await getPublicEnquireMeta();
  assert.equal(meta.retentionMonths, 6);
  const preGrades = meta.sections.find((s) => s.slug === "pre-school")?.grades.map((g) => g.name);
  assert.deepEqual(preGrades, ["Playgroup", "Reception", "PP1", "PP2"]);
  const senGrades = meta.sections.find((s) => s.slug === "senior")?.grades.map((g) => g.name);
  assert.deepEqual(senGrades, ["Grade 10", "Grade 11", "Grade 12"]);

  assert.equal(touchRows.length, 1, "Must record exactly 1 touch");
  assert.equal(taskRows.length, 1, "Must record exactly 1 task");

  // Also verify submission WITHOUT a question still records "Website enquiry sent"
  const tokenNoQ = randToken();
  const resNoQ = await submitPublicEnquiry({
    draftToken: tokenNoQ,
    admissionsConsent: true,
    newsConsent: false,
    name: "No Question Parent",
    phone: randKePhone(),
    replyPreference: "call",
    sectionSlug: "pre-school",
    gradeValue: "Not sure yet",
    intakeValue: "Not sure yet",
  });
  const [appNoQ] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, resNoQ.reference))
    .limit(1);
  const actsNoQ = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, appNoQ.id));
  assert.equal(actsNoQ.length, 1);
  assert.equal(actsNoQ[0].summary, "Website enquiry sent");
  assert.equal(actsNoQ[0].body, null);
});

test.after(async () => {
  await cleanupByReference("MEC-NONE");
  await pool.end();
});
