import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { and, asc, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { applications, families, grades, guardians, intakes, touches, users } from "../src/db/schema";
import { generateEnquiryCode, normaliseReferralCode } from "../src/lib/enquiry-links";
import { getNavItemsForRole, type UserRole } from "../src/server/auth/rbac";
import type { SessionUser } from "../src/server/auth/session";
import { redirectToEnquire } from "../src/server/public-url";
import { createEnquiry, previewNextStepDue } from "../src/server/services/enquiry-service";
import { ForbiddenError, getFamilyRecord } from "../src/server/services/family-service";
import {
  hashDraftToken,
  savePublicDraft,
  submitPublicEnquiry,
  type PublicDraftInput,
} from "../src/server/services/public-enquire-service";
import {
  createQrPlacement,
  listQrPlacements,
  QrPlacementError,
  renderQrPlacementImage,
  setQrPlacementActive,
} from "../src/server/services/qr-placement-service";
import { ensureReferralCode, findReferrer } from "../src/server/services/referral-service";

after(() => pool.end());

const phone = () => `07${crypto.randomInt(10000000, 99999999)}`;
const unique = (text: string) => `${text} ${crypto.randomBytes(4).toString("hex")}`;

async function actorFor(role: UserRole): Promise<SessionUser> {
  const [u] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, role), eq(users.status, "active")))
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

function form(extra: Partial<PublicDraftInput> = {}): PublicDraftInput {
  return {
    draftToken: crypto.randomBytes(24).toString("hex"),
    admissionsConsent: true,
    name: "Test Parent Kamau",
    phone: phone(),
    sectionSlug: "primary",
    gradeValue: "Not sure yet",
    intakeValue: "Not sure yet",
    ...extra,
  };
}

async function appFor(input: PublicDraftInput) {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(input.draftToken)))
    .limit(1);
  assert.ok(app);
  return app;
}

async function makeReferrer(name = "Test Referrer Njeri") {
  const input = form({ name });
  await submitPublicEnquiry(input);
  const app = await appFor(input);
  const [guardian] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, app.familyId))
    .limit(1);
  const admin = await actorFor("super_admin");
  const code = await ensureReferralCode({ familyId: app.familyId, guardianId: guardian.id }, admin);
  return { familyId: app.familyId, guardian, code, phone: input.phone, admin };
}

test("Codes avoid lookalike characters and typed codes are tidied", () => {
  for (let i = 0; i < 200; i++) {
    assert.match(generateEnquiryCode(), /^[23456789A-HJKMNP-Z]{6}$/);
  }
  assert.equal(normaliseReferralCode(" k7m-3pq "), "K7M3PQ");
  assert.equal(normaliseReferralCode("%"), null);
});

test("Short links always go to the form on the same host, with the code encoded", () => {
  const res = redirectToEnquire("qr", "A&ref=B");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/enquire?qr=A%26ref%3DB");
});

test("Only roles that manage sources see QR codes in the menu", () => {
  const sees = (role: UserRole) => getNavItemsForRole(role).some((i) => i.key === "qr-codes");
  assert.equal(sees("marketing"), true);
  assert.equal(sees("super_admin"), true);
  for (const role of ["head_of_admissions", "admissions_officer", "leadership", "front_office"] as const) {
    assert.equal(sees(role), false, role);
  }
});

test("An enquiry from a QR code is attributed to its placement, also after it is retired", async () => {
  const marketing = await actorFor("marketing");
  const name = unique("Banner, Ngong Road");
  const placement = await createQrPlacement({ name, campaign: "Term 2" }, marketing);
  const code = placement.link.split("/q/")[1];

  const first = form({ attribution: { qrCode: code.toLowerCase() } });
  await submitPublicEnquiry(first);
  const app = await appFor(first);
  assert.equal(app.firstChannel, "qr_code");
  assert.equal(app.firstSourceId, placement.id);
  assert.equal(app.firstSourceLabel, name);
  assert.ok(app.ownerId);
  assert.ok(app.firstResponseDueAt);

  await setQrPlacementActive(placement.id, false, marketing);
  const second = form({ attribution: { qrCode: code } });
  await submitPublicEnquiry(second);
  assert.equal((await appFor(second)).firstSourceId, placement.id);

  const asAdmin = (await listQrPlacements({ role: "super_admin" })).find((p) => p.id === placement.id);
  assert.equal(asAdmin?.enquiries, 2);
  assert.equal(asAdmin?.isActive, false);
  const asMarketing = (await listQrPlacements({ role: "marketing" })).find((p) => p.id === placement.id);
  assert.equal(asMarketing?.enquiries, null, "Marketing must not see exact small counts here");
});

test("Placement names are unique and images are real files", async () => {
  const marketing = await actorFor("marketing");
  const name = unique("Matatu route 125");
  const placement = await createQrPlacement({ name }, marketing);
  await assert.rejects(
    () => createQrPlacement({ name: name.toUpperCase() }, marketing),
    (err) => err instanceof QrPlacementError && err.status === 409
  );

  const png = await renderQrPlacementImage(placement.id, "png");
  assert.equal(Buffer.from(png.body.slice(1, 4)).toString(), "PNG");
  const svg = await renderQrPlacementImage(placement.id, "svg");
  assert.match(Buffer.from(svg.body).toString(), /^<svg/);
  assert.match(svg.filename, /^mec-qr-matatu-route-125-[0-9a-f]+\.svg$/);
});

test("Wildcards and unknown codes never match a placement or a parent", async () => {
  await makeReferrer();
  for (const code of ["%", "______", "ZZZZZZZZ"]) {
    const input = form({ referralCode: code, attribution: { qrCode: code } });
    await submitPublicEnquiry(input);
    const app = await appFor(input);
    assert.equal(app.firstChannel, "website", code);
    assert.equal(app.referredByGuardianId, null, code);
  }
});

test("A referral link credits the parent without putting their name in the source", async () => {
  const ref = await makeReferrer();
  const input = form({ referralCode: ref.code, attribution: { referralCodeParam: ref.code } });
  await submitPublicEnquiry(input);
  const app = await appFor(input);
  assert.equal(app.firstChannel, "referral");
  assert.equal(app.firstSourceLabel, "Parent referral");
  assert.equal(app.referredByGuardianId, ref.guardian.id);

  const record = await getFamilyRecord(app.familyId, ref.admin, { skipAudit: true });
  assert.deepEqual(record.children[0].enquiryDetails?.referredBy, {
    name: ref.guardian.name,
    familyId: ref.familyId,
  });
  const referrerRecord = await getFamilyRecord(ref.familyId, ref.admin, { skipAudit: true });
  assert.equal(referrerRecord.guardians[0].referral?.referredFamilies, 1);
  assert.ok(referrerRecord.guardians[0].referral?.link?.endsWith(`/r/${ref.code}`));
});

test("A code typed after the first autosave still credits the parent and keeps the first source", async () => {
  const ref = await makeReferrer();
  const input = form();
  await savePublicDraft(input);
  await savePublicDraft({ ...input, referralCode: ref.code.slice(0, 4) });
  assert.equal((await appFor(input)).referredByGuardianId, null);

  const typed = `${ref.code.slice(0, 3).toLowerCase()}-${ref.code.slice(3)}`;
  await submitPublicEnquiry({ ...input, referralCode: typed });
  await submitPublicEnquiry({ ...input, referralCode: typed });

  const app = await appFor(input);
  assert.equal(app.firstChannel, "website");
  assert.equal(app.referredByGuardianId, ref.guardian.id);
  const rows = await db
    .select()
    .from(touches)
    .where(eq(touches.applicationId, app.id))
    .orderBy(asc(touches.createdAt));
  assert.deepEqual(
    rows.map((t) => [t.channel, t.isFirstTouch]),
    [
      ["website", true],
      ["referral", false],
    ]
  );
});

test("Parents cannot refer themselves, and a code survives a guardian merge", async () => {
  const ref = await makeReferrer();
  const own = form({ phone: ref.phone, referralCode: ref.code });
  await submitPublicEnquiry(own);
  const app = await appFor(own);
  assert.equal(app.firstChannel, "website");
  assert.equal(app.referredByGuardianId, null);
  assert.equal(await findReferrer(ref.code, { familyId: ref.familyId }), null);
  const record = await getFamilyRecord(app.familyId, ref.admin, { skipAudit: true });
  const details = record.children.find((c) => c.applicationId === app.id)?.enquiryDetails;
  assert.equal(details?.referralIsOwnCode, true);

  const other = await makeReferrer("Test Referrer Wanjiru");
  await db
    .update(guardians)
    .set({ mergedIntoGuardianId: other.guardian.id })
    .where(eq(guardians.id, ref.guardian.id));
  assert.deepEqual(await findReferrer(ref.code), { id: other.guardian.id });
});

test("Staff can log a referral with a code, and unknown codes are kept for checking", async () => {
  const ref = await makeReferrer();
  const [grade] = await db.select().from(grades).where(eq(grades.isActive, true)).limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isActive, true)).limit(1);
  const log = async (referralCode: string, from = phone()) => {
    const res = await createEnquiry(
      {
        channel: "referral",
        phone: from,
        guardianName: "Test Parent Otieno",
        childName: "Test Child",
        gradeId: grade.id,
        intakeId: intake.id,
        referralCode,
        admissionsServiceConsent: true,
        marketingConsent: false,
      } as Parameters<typeof createEnquiry>[0],
      ref.admin
    );
    const [app] = await db.select().from(applications).where(eq(applications.id, res.applicationId));
    return { ...app, codeStatus: res.referralCodeStatus };
  };

  const known = await log(ref.code.toLowerCase());
  assert.equal(known.referredByGuardianId, ref.guardian.id);
  assert.equal(known.firstSourceLabel, "Parent referral");
  const unknown = await log("NOPE99");
  assert.equal(unknown.referredByGuardianId, null);
  assert.equal(unknown.referralCodeRaw, "NOPE99");
  assert.deepEqual(
    [known.codeStatus, unknown.codeStatus, (await log(ref.code, ref.phone)).codeStatus, (await log("")).codeStatus],
    ["found", "unknown", "own", null]
  );
});

test("Referral codes are created once and only by staff who can edit the family", async () => {
  const ref = await makeReferrer();
  const again = await Promise.all(
    [1, 2, 3].map(() =>
      ensureReferralCode({ familyId: ref.familyId, guardianId: ref.guardian.id }, ref.admin)
    )
  );
  assert.deepEqual(new Set(again), new Set([ref.code]));

  await db.update(families).set({ ownerId: ref.admin.id }).where(eq(families.id, ref.familyId));
  await db.update(applications).set({ ownerId: ref.admin.id }).where(eq(applications.familyId, ref.familyId));
  for (const role of ["marketing", "leadership", "front_office", "admissions_officer"] as const) {
    const actor = await actorFor(role);
    await assert.rejects(
      () => ensureReferralCode({ familyId: ref.familyId, guardianId: ref.guardian.id }, actor),
      ForbiddenError,
      role
    );
  }
});

test("The next-step date shown before saving is the one that is saved", async () => {
  const admin = await actorFor("super_admin");
  const frontOffice = await actorFor("front_office");
  const [grade] = await db.select().from(grades).where(eq(grades.isActive, true)).limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isActive, true)).limit(1);
  for (const channel of ["referral", "telephone", "email"] as const) {
    for (const actor of [admin, frontOffice]) {
      for (const family of ["someone else's", "their own"] as const) {
        const base = {
          channel,
          phone: phone(),
          guardianName: "Test Parent Next",
          childName: "Test Child",
          gradeId: grade.id,
          intakeId: intake.id,
          guardianEmail: `next.${crypto.randomBytes(4).toString("hex")}@example.com`,
          admissionsServiceConsent: true,
          marketingConsent: false,
        } as Parameters<typeof createEnquiry>[0];
        let attachToFamilyId: string | undefined;
        if (family === "their own") {
          attachToFamilyId = (await createEnquiry(base, actor)).familyId;
          await db.update(families).set({ ownerId: actor.id }).where(eq(families.id, attachToFamilyId));
        }
        const preview = (await previewNextStepDue(actor))[channel];
        const saved = await createEnquiry({ ...base, attachToFamilyId }, actor);
        const shown = saved.ownerId === actor.id ? preview.yours : preview.someoneElses;
        const gap = Math.abs(Date.parse(shown) - Date.parse(saved.nextStepDueAt));
        assert.ok(gap < 60_000, `${channel}, ${actor.role}, ${family}: ${shown} / ${saved.nextStepDueAt}`);
      }
    }
  }
});
