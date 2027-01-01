import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import { applications, auditLogs, families, users } from "../src/db/schema";
import { FAMILY_TAGS_MAX } from "../src/lib/family-flags";
import {
  FamilyFlagsError,
  suggestFamilyFlags,
  updateFamilyFlags,
} from "../src/server/services/family-flags-service";
import { ForbiddenError, getFamilyRecord, listFamilies } from "../src/server/services/family-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import { getPipelineData } from "../src/server/services/pipeline-service";
import { CURRENT_PARENT_TAG } from "../src/server/services/referral-service";
import { actorFor, makeFamily, otherOfficer } from "./helpers";

after(() => pool.end());

const familyRow = async (id: string) =>
  (await db.select().from(families).where(eq(families.id, id)).limit(1))[0];

test("Flags and tags are tidied, saved, logged, and shown on the record and lists", async () => {
  const admin = await actorFor("super_admin");
  const { familyId } = await makeFamily(admin);
  const saved = await updateFamilyFlags(
    {
      familyId,
      flags: {
        siblingAtMec: true,
        siblingDetail: "  Amani,   Grade 4 ",
        alumniDetail: "left behind without its flag",
        staffChild: false,
      },
      tags: [" Open  day helper ", "open day helper", "", CURRENT_PARENT_TAG],
    },
    admin
  );
  assert.deepEqual(saved, {
    flags: { siblingAtMec: true, siblingDetail: "Amani, Grade 4" },
    tags: ["Open day helper"],
  });

  const [entry] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "family.flags_update"), eq(auditLogs.entityId, familyId)));
  assert.deepEqual(entry.afterJson, saved);

  const record = await getFamilyRecord(familyId, admin);
  assert.deepEqual(record.flags?.flags, saved.flags);
  assert.ok(record.activities.items.some((a) => a.summary === "Family flags and tags changed"));

  const siblings = await listFamilies({ flag: "siblingAtMec" }, admin);
  assert.deepEqual(siblings.find((f) => f.id === familyId)?.flags, [
    "Sibling at MEC",
    "Open day helper",
  ]);
  const alumni = await listFamilies({ flag: "alumniParent" }, admin);
  assert.ok(!alumni.some((f) => f.id === familyId));

  const pipeline = await getPipelineData(admin, { tag: "Sibling at MEC" });
  const cards = Object.values(pipeline.columns).flat();
  assert.ok(cards.some((c) => c.familyId === familyId));
  assert.ok(cards.every((c) => c.tags.includes("Sibling at MEC")));
});

test("Only people who can edit the family change its flags, and reception does not see them", async () => {
  const reception = await actorFor("front_office");
  const { familyId, ownerId } = await makeFamily(reception);
  const admin = await actorFor("super_admin");
  await updateFamilyFlags({ familyId, flags: { staffChild: true }, tags: [] }, admin);

  const change = { familyId, flags: {}, tags: [] };
  for (const actor of [
    reception,
    await actorFor("marketing"),
    await actorFor("leadership"),
    await otherOfficer(ownerId),
  ]) {
    await assert.rejects(updateFamilyFlags(change, actor), ForbiddenError, actor.role);
  }
  assert.equal((await getFamilyRecord(familyId, reception)).flags, null);
  const listed = (await listFamilies({ flag: "alumniParent" }, reception)).find(
    (f) => f.id === familyId
  );
  assert.deepEqual(listed?.flags, []);

  const [owner] = await db.select().from(users).where(eq(users.id, ownerId!));
  await updateFamilyFlags(change, { ...admin, id: owner.id, role: "admissions_officer" });
  assert.deepEqual((await familyRow(familyId)).flags, {});
});

test("The import tag cannot be removed by hand, and there is a limit on tags", async () => {
  const admin = await actorFor("super_admin");
  const { familyId } = await makeFamily(admin);
  await db.update(families).set({ tags: [CURRENT_PARENT_TAG] }).where(eq(families.id, familyId));
  const saved = await updateFamilyFlags({ familyId, flags: {}, tags: ["Choir"] }, admin);
  assert.deepEqual(saved.tags, [CURRENT_PARENT_TAG, "Choir"]);
  await assert.rejects(
    updateFamilyFlags(
      { familyId, flags: {}, tags: Array.from({ length: FAMILY_TAGS_MAX + 1 }, (_, i) => `t${i}`) },
      admin
    ),
    FamilyFlagsError
  );
});

test("Suggestions come from the family's own records and stop once the flag is set", async () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, n));
  const app = (over: object) => ({
    childId: "a",
    childName: "Amani",
    reference: "MEC-2027-0001",
    stage: "new",
    createdAt: day(1),
    closedAt: null,
    ...over,
  });
  const none = { flags: {}, tags: [] };
  const enrolled = app({ stage: "enrolled" });

  assert.deepEqual(suggestFamilyFlags(none, [enrolled]), [], "an only child has no sibling");
  const [sibling] = suggestFamilyFlags(none, [enrolled, app({ childId: "b" })]);
  assert.equal(sibling.key, "siblingAtMec");
  assert.match(sibling.reason, /Amani is enrolled/);
  assert.deepEqual(
    suggestFamilyFlags({ flags: { siblingAtMec: true }, tags: [] }, [enrolled, app({ childId: "b" })]),
    []
  );

  const lost = app({ stage: "lost", closedAt: day(5) });
  assert.deepEqual(suggestFamilyFlags(none, [lost, app({ createdAt: day(2) })]), []);
  assert.equal(
    suggestFamilyFlags(none, [lost, app({ createdAt: day(9) })])[0].key,
    "returningFamily"
  );
});

test("A merge brings flags across, and undoing it takes back only what the merge added", async () => {
  const admin = await actorFor("super_admin");
  const source = await makeFamily(admin);
  const target = await makeFamily(admin);
  await updateFamilyFlags(
    {
      familyId: source.familyId,
      flags: { siblingAtMec: true, alumniParent: true, alumniDetail: "Mother, 2004" },
      tags: ["Choir", "Bus route 3"],
    },
    admin
  );
  await updateFamilyFlags(
    { familyId: target.familyId, flags: { siblingAtMec: true }, tags: ["choir"] },
    admin
  );

  const merge = await executeFamilyMerge({
    sourceFamilyId: source.familyId,
    targetFamilyId: target.familyId,
    actor: admin,
  });
  const merged = await familyRow(target.familyId);
  assert.deepEqual(merged.flags, {
    siblingAtMec: true,
    alumniParent: true,
    alumniDetail: "Mother, 2004",
  });
  assert.deepEqual(merged.tags, ["choir", "Bus route 3"]);

  await updateFamilyFlags(
    { familyId: target.familyId, flags: { ...merged.flags, staffChild: true }, tags: merged.tags },
    admin
  );
  await undoFamilyMerge({ mergeId: merge.id, actor: admin });
  const after = await familyRow(target.familyId);
  assert.deepEqual(after.flags, { siblingAtMec: true, staffChild: true });
  assert.deepEqual(after.tags, ["choir"]);
  assert.equal((await familyRow(source.familyId)).flags.alumniDetail, "Mother, 2004");
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, source.applicationId));
  assert.equal(app.familyId, source.familyId);
});
