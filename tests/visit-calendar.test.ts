import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, between, eq, inArray } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  applications,
  families,
  grades,
  guardians,
  intakes,
  outboundMessages,
  publicHolidays,
  users,
  visits,
  visitSlots,
} from "../src/db/schema";
import { addDays, calendarRange, startOfWeek, toNairobiYmd } from "../src/lib/visits";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { ForbiddenError } from "../src/server/services/family-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import {
  createVisitSlots,
  deleteVisitSlot,
  getHostClashNotice,
  getVisitCalendar,
  listBookableSlots,
  updateVisitSlot,
} from "../src/server/services/visit-slot-service";
import { bookVisit, updateVisitStatus } from "../src/server/services/visit-service";

/** A Monday a few months ahead, different on each run so earlier runs do not get in the way. */
const MONDAY = startOfWeek(addDays(toNairobiYmd(new Date()), 60 + crypto.randomInt(30) * 7));

const madeUserIds: string[] = [];

async function makeUser(role: SessionUser["role"], name: string): Promise<SessionUser> {
  const [u] = await db
    .insert(users)
    .values({
      name,
      email: `${crypto.randomUUID()}@example.test`,
      passwordHash: "not-a-real-hash",
      role,
      status: "active",
    })
    .returning();
  madeUserIds.push(u.id);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    sectionSlugs: [],
    totpEnabled: false,
    sessionId: "test-session",
    twoFactorVerified: true,
  };
}

async function makeFamily(actor: SessionUser, ownerId: string | null, familyPhone?: string) {
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const created = await createEnquiry(
    {
      channel: "telephone",
      phone: familyPhone ?? `07${crypto.randomInt(10000000, 99999999)}`,
      guardianName: "Calendar Test Parent",
      childName: `Calendar Child ${crypto.randomInt(100000)}`,
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    actor
  );
  await db.update(families).set({ ownerId }).where(eq(families.id, created.familyId));
  await db.update(applications).set({ ownerId }).where(eq(applications.id, created.applicationId));
  return { familyId: created.familyId, applicationId: created.applicationId };
}

async function addSibling(family: { familyId: string; applicationId: string }) {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, family.applicationId));
  const { id: _id, reference: _reference, ...rest } = app;
  const [sibling] = await db
    .insert(applications)
    .values({ ...rest, reference: `TEST-${crypto.randomUUID().slice(0, 8)}` })
    .returning();
  return { familyId: family.familyId, applicationId: sibling.id };
}

async function makeSlot(
  actor: SessionUser,
  date: string,
  values: Partial<Parameters<typeof createVisitSlots>[0]> = {}
) {
  const host = values.hostId === undefined ? await makeUser("admissions_officer", "Slot Host") : null;
  const hostId = values.hostId === undefined ? host!.id : values.hostId;
  await createVisitSlots({
    type: "tour",
    date,
    startTime: "10:00",
    endTime: "11:00",
    capacity: 1,
    repeat: "none",
    ...values,
    hostId,
    actor,
  });
  const [slot] = await db
    .select()
    .from(visitSlots)
    .where(
      and(
        eq(visitSlots.createdBy, actor.id),
        eq(visitSlots.startsAt, new Date(`${date}T${values.startTime ?? "10:00"}:00+03:00`))
      )
    );
  return slot;
}

test("a visiting time takes no more families than it has places, even when two book at once", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const slot = await makeSlot(head, MONDAY, { capacity: 2 });
  const fams = await Promise.all([1, 2, 3, 4].map(() => makeFamily(head, null)));

  const results = await Promise.allSettled(
    fams.map((f) => bookVisit({ ...f, type: "tour", slotId: slot.id, actor: head }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  for (const r of results) if (r.status === "rejected") assert.match(r.reason.message, /full/);

  // A brother or sister shares the family's place, but the same child is not booked twice.
  const bookedIdx = results.findIndex((r) => r.status === "fulfilled");
  const sibling = await addSibling(fams[bookedIdx]);
  await bookVisit({ ...sibling, type: "tour", slotId: slot.id, actor: head });
  await assert.rejects(
    bookVisit({ ...sibling, type: "tour", slotId: slot.id, actor: head }),
    /already booked/
  );

  // The visit takes its times and host from the visiting time.
  const booked = await db.select().from(visits).where(eq(visits.slotId, slot.id));
  assert.equal(booked.length, 3);
  for (const v of booked) {
    assert.equal(v.startsAt.getTime(), slot.startsAt.getTime());
    assert.equal(v.hostId, slot.hostId);
  }
});

test("assessments count children, not families", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const slot = await makeSlot(head, addDays(MONDAY, 1), { type: "assessment" });
  const fam = await makeFamily(head, null);
  await bookVisit({ ...fam, type: "assessment", slotId: slot.id, actor: head });
  const sibling = await addSibling(fam);
  await assert.rejects(
    bookVisit({ ...sibling, type: "assessment", slotId: slot.id, actor: head }),
    /full/
  );
});

test("cancelling or rescheduling frees the place, and rescheduling keeps to the limit", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const a = await makeSlot(head, addDays(MONDAY, 2), { startTime: "09:00", endTime: "10:00" });
  const b = await makeSlot(head, addDays(MONDAY, 2), { startTime: "14:00", endTime: "15:00" });
  const [f1, f2] = [await makeFamily(head, null), await makeFamily(head, null)];
  const v1 = await bookVisit({ ...f1, type: "tour", slotId: a.id, actor: head });
  const v2 = await bookVisit({ ...f2, type: "tour", slotId: b.id, actor: head });

  const move = (visitId: string, slotId: string) =>
    updateVisitStatus({ visitId, status: "rescheduled", slotId, actor: head });
  await assert.rejects(move(v1.id, b.id), /full/);
  await assert.rejects(move(v1.id, a.id), /already booked at that time/);

  await updateVisitStatus({ visitId: v2.id, status: "cancelled", notes: "Travelling", actor: head });
  await assert.rejects(move(v2.id, a.id), /already marked cancelled/);
  const moved = await move(v1.id, b.id);
  assert.equal(moved.slotId, b.id);
  assert.equal(moved.hostId, b.hostId);

  const [slotA] = (await listBookableSlots({ type: "tour", familyId: f2.familyId }, head)).filter(
    (s) => s.id === a.id
  );
  assert.equal(slotA.placesLeft, 1);
});

test("a time of its own cannot get round a visiting time's limit, and a busy host is pointed out", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const slot = await makeSlot(head, addDays(MONDAY, 3), { capacity: 3 });
  const [f1, f2] = [await makeFamily(head, null), await makeFamily(head, null)];
  const at = (from: string, to: string) => ({
    startsAt: new Date(`${addDays(MONDAY, 3)}T${from}:00+03:00`),
    endsAt: new Date(`${addDays(MONDAY, 3)}T${to}:00+03:00`),
  });

  await assert.rejects(
    bookVisit({ ...f1, type: "tour", ...at("10:30", "11:30"), hostId: slot.hostId, actor: head }),
    /visiting time for this at 10:00/
  );
  const own = await bookVisit({ ...f1, type: "tour", ...at("11:00", "12:00"), hostId: slot.hostId, actor: head });
  assert.equal(own.slotId, null);
  // Another child of the same family is met together, so only the second family is a clash.
  const sibling = await addSibling(f1);
  const together = await bookVisit({ ...sibling, type: "meeting", ...at("11:30", "12:30"), hostId: slot.hostId, actor: head });
  assert.equal(await getHostClashNotice(together.id), null);
  const clash = await bookVisit({ ...f2, type: "meeting", ...at("11:30", "12:30"), hostId: slot.hostId, actor: head });
  assert.match((await getHostClashNotice(clash.id)) ?? "", /Slot Host also has another family from 11:00/);
});

test("rescheduling away from a host who has left moves the visit to the person rescheduling", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const leaver = await makeUser("admissions_officer", "Leaver");
  const fam = await makeFamily(head, null);
  const day = addDays(MONDAY, 5);
  const at = (from: string, to: string) => ({
    startsAt: new Date(`${day}T${from}:00+03:00`),
    endsAt: new Date(`${day}T${to}:00+03:00`),
  });
  const v = await bookVisit({ ...fam, type: "meeting", ...at("08:00", "08:30"), hostId: leaver.id, actor: head });
  await db.update(users).set({ status: "deactivated" }).where(eq(users.id, leaver.id));
  const moved = await updateVisitStatus({ visitId: v.id, status: "rescheduled", ...at("09:00", "09:30"), actor: head });
  assert.equal(moved.hostId, head.id);
});

test("repeating leaves out closed days, holidays and clashes, and adding it again adds nothing", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const host = await makeUser("admissions_officer", "Repeat Host");
  const holiday = addDays(MONDAY, 9);
  await db
    .insert(publicHolidays)
    .values({ holidayDate: holiday, name: "Made-up holiday" })
    .onConflictDoNothing();
  try {
    // The school's real holidays may fall in these two weeks as well.
    const holidays = await db
      .select()
      .from(publicHolidays)
      .where(between(publicHolidays.holidayDate, MONDAY, addDays(MONDAY, 13)));
    const closed = holidays.filter(
      (h) => new Date(`${h.holidayDate}T00:00:00Z`).getUTCDay() !== 0
    ).length;
    const params = {
      type: "meeting" as const,
      date: MONDAY,
      startTime: "15:00",
      endTime: "15:30",
      capacity: 1,
      hostId: host.id,
      repeat: "school_days" as const,
      until: addDays(MONDAY, 13),
      actor: head,
    };
    // Two weeks of Monday to Saturday, less the holidays.
    const first = await createVisitSlots(params);
    assert.equal(first.created, 12 - closed);
    assert.equal(first.skippedClosed, holidays.length);
    await assert.rejects(createVisitSlots(params), /already a visiting time/);
    const saturday = { ...params, date: addDays(MONDAY, 5), startTime: "14:45", endTime: "15:45" };
    await assert.rejects(createVisitSlots(saturday), /already a visiting time/);

    const cal = await getVisitCalendar(
      { from: MONDAY, to: addDays(MONDAY, 13), hostId: host.id },
      head
    );
    assert.equal(cal.slots.length, first.created);
    const day = cal.days.find((d) => d.ymd === holiday);
    assert.deepEqual([day?.isClosed, day?.holidayName], [true, "Made-up holiday"]);
  } finally {
    await db.delete(publicHolidays).where(eq(publicHolidays.holidayDate, holiday));
  }
});

test("changing a visiting time respects families already booked", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const slot = await makeSlot(head, addDays(MONDAY, 4), { capacity: 3 });
  const [f1, f2, f3] = await Promise.all([1, 2, 3].map(() => makeFamily(head, null)));
  const v1 = await bookVisit({ ...f1, type: "tour", slotId: slot.id, actor: head });
  await bookVisit({ ...f2, type: "tour", slotId: slot.id, actor: head });

  await assert.rejects(updateVisitSlot({ slotId: slot.id, capacity: 1, actor: head }), /fewer than 2/);
  await assert.rejects(deleteVisitSlot({ slotId: slot.id, actor: head }), /booked/);

  const newHost = await makeUser("admissions_officer", "New Host");
  await updateVisitSlot({ slotId: slot.id, capacity: 2, hostId: newHost.id, actor: head });
  const [after] = await db.select().from(visits).where(eq(visits.id, v1.id));
  assert.equal(after.hostId, newHost.id);

  await updateVisitSlot({ slotId: slot.id, capacity: 3, isOpen: false, actor: head });
  await assert.rejects(
    bookVisit({ ...f3, type: "tour", slotId: slot.id, actor: head }),
    /closed to new bookings/
  );

  const empty = await makeSlot(head, addDays(MONDAY, 4), { startTime: "16:00", endTime: "16:30" });
  await deleteVisitSlot({ slotId: empty.id, actor: head });
});

test("roles: officers book but do not change times, and do not see other officers' families", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const [owner, other, host] = [
    await makeUser("admissions_officer", "Owner"),
    await makeUser("admissions_officer", "Other"),
    await makeUser("admissions_officer", "Host"),
  ];
  const day = addDays(MONDAY, 7);
  const slot = await makeSlot(head, day, { capacity: 4, hostId: host.id });
  const fam = await makeFamily(head, owner.id);
  const visit = await bookVisit({ ...fam, type: "tour", slotId: slot.id, actor: owner });

  const see = async (actor: SessionUser) => {
    const cal = await getVisitCalendar({ from: day, to: day }, actor);
    const found = cal.slots.find((s) => s.id === slot.id);
    assert.equal(found?.taken, 1);
    return found!.bookings[0];
  };
  assert.equal((await see(owner)).canOpenFamily, true);
  assert.equal((await see(head)).canOpenFamily, true);
  const hidden = await see(other);
  assert.equal(hidden.family, null);
  assert.equal(hidden.canMark, false);
  const hosted = await see(host);
  assert.equal(hosted.family?.guardianName, "Calendar Test Parent");
  assert.deepEqual([hosted.canOpenFamily, hosted.canMark], [false, true]);

  // The host records attendance but cannot cancel or move another officer's visit.
  const later = new Date(slot.startsAt.getTime() + 60_000);
  await assert.rejects(
    updateVisitStatus({ visitId: visit.id, status: "cancelled", notes: "x", actor: host }),
    ForbiddenError
  );
  await assert.rejects(
    updateVisitStatus({ visitId: visit.id, status: "attended", actor: other, now: later }),
    ForbiddenError
  );
  const done = await updateVisitStatus({ visitId: visit.id, status: "attended", actor: host, now: later });
  assert.equal(done.status, "attended");

  await assert.rejects(updateVisitSlot({ slotId: slot.id, capacity: 9, actor: owner }), ForbiddenError);
  await assert.rejects(deleteVisitSlot({ slotId: slot.id, actor: owner }), ForbiddenError);
  await assert.rejects(makeSlot(owner, addDays(MONDAY, 8)), ForbiddenError);
  for (const role of ["marketing", "leadership", "front_office"] as const) {
    const outsider = await makeUser(role, "Outsider");
    await assert.rejects(getVisitCalendar({ from: day, to: day }, outsider), ForbiddenError);
    await assert.rejects(
      listBookableSlots({ type: "tour", familyId: fam.familyId }, outsider),
      ForbiddenError
    );
  }
});

test("marking who came takes the visit's waiting emails out of the release queue", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const slot = await makeSlot(head, addDays(MONDAY, 11), { capacity: 2 });
  const later = new Date(slot.startsAt.getTime() + 60_000);
  for (const status of ["attended", "no_show"] as const) {
    const fam = await makeFamily(head, head.id);
    await db
      .update(guardians)
      .set({ email: `${crypto.randomUUID()}@example.test` })
      .where(eq(guardians.familyId, fam.familyId));
    const visit = await bookVisit({ ...fam, type: "tour", slotId: slot.id, actor: head });
    const statuses = async () =>
      (
        await db
          .select({ status: outboundMessages.status })
          .from(outboundMessages)
          .where(eq(outboundMessages.visitId, visit.id))
      ).map((m) => m.status);
    const before = await statuses();
    assert.equal(before.length, 1);
    assert.notEqual(before[0], "cancelled");
    await updateVisitStatus({ visitId: visit.id, status, actor: head, now: later });
    assert.deepEqual(await statuses(), ["cancelled"]);
  }
});

test("a visit rescheduled to today shows under Visits today", async () => {
  const head = await makeUser("head_of_admissions", "Test Head");
  const officer = await makeUser("admissions_officer", "Today Officer");
  const fam = await makeFamily(head, officer.id);
  const day = addDays(MONDAY, 10);
  const v = await bookVisit({
    ...fam,
    type: "meeting",
    startsAt: new Date(`${day}T08:00:00+03:00`),
    endsAt: new Date(`${day}T08:30:00+03:00`),
    actor: officer,
  });
  const today = toNairobiYmd(new Date());
  await db
    .update(visits)
    .set({
      status: "rescheduled",
      startsAt: new Date(`${today}T12:00:00+03:00`),
      endsAt: new Date(`${today}T12:30:00+03:00`),
    })
    .where(eq(visits.id, v.id));
  const data = await getMyDayData(officer);
  assert.deepEqual(data.visitsToday.map((x) => x.visitId), [v.id]);
});

test("a month view starts on a Monday and covers whole weeks", () => {
  assert.deepEqual(calendarRange("month", "2027-02-10"), { from: "2027-02-01", to: "2027-02-28" });
  assert.deepEqual(calendarRange("month", "2027-01-31"), { from: "2026-12-28", to: "2027-01-31" });
});

test.after(async () => {
  // Leave the seeded staff as the only active ones for other test files.
  await db.update(users).set({ status: "deactivated" }).where(inArray(users.id, madeUserIds));
  await pool.end();
});
