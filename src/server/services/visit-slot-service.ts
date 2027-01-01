import { and, asc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  children,
  families,
  guardians,
  publicHolidays,
  users,
  visits,
  visitSlots,
} from "@/db/schema";
import { formatDateTimeNairobi, formatTimeNairobi } from "@/lib/format";
import {
  addDays,
  nairobiDateTime,
  placeUnit,
  toNairobiYmd,
  VISIT_TYPE_LABELS,
  type BookableSlot,
  type CalendarBooking,
  type CalendarSlot,
  type VisitCalendarData,
  type VisitType,
} from "@/lib/visits";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import { isWorkingDay, loadWorkingCalendarFromDb } from "./working-time";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbOrTx = Tx | typeof db;
type SlotRow = typeof visitSlots.$inferSelect;

/** How far ahead visiting times can be added, and how many in one go. */
const MAX_DAYS_AHEAD = 366;
const MAX_SLOTS_AT_ONCE = 200;

function requireCalendar(actor: SessionUser) {
  if (!hasCapability(actor.role, "visit.calendar")) {
    throw new ForbiddenError("You do not have permission to see the visit calendar.");
  }
}

function requireManageSlots(actor: SessionUser) {
  if (!hasCapability(actor.role, "visit.manage_slots")) {
    throw new ForbiddenError("Only the Head of Admissions can change visiting times.");
  }
}

/** Tours and meetings count families; assessments count children. Cancelled visits free their place. */
function countPlaces(type: VisitType, booked: Array<{ familyId: string }>): number {
  return type === "assessment" ? booked.length : new Set(booked.map((b) => b.familyId)).size;
}

async function loadSlotVisits(tx: DbOrTx, slotIds: string[]) {
  if (slotIds.length === 0) return [];
  return tx
    .select({
      id: visits.id,
      slotId: visits.slotId,
      familyId: visits.familyId,
      applicationId: visits.applicationId,
    })
    .from(visits)
    .where(and(inArray(visits.slotId, slotIds), ne(visits.status, "cancelled")));
}

async function requireActiveHost(tx: DbOrTx, hostId: string) {
  const [host] = await tx
    .select({ id: users.id, name: users.name, status: users.status })
    .from(users)
    .where(eq(users.id, hostId))
    .limit(1);
  if (!host || host.status !== "active") {
    throw new Error("Choose an active staff member as the host.");
  }
  return host;
}

/**
 * Says when a visit's host is also down for another family at the same time. It is a warning,
 * not a rule: colleagues often stand in for each other. Everyone in one visiting time, and
 * children of one family, are met together, so they do not count.
 */
export async function getHostClashNotice(visitId: string): Promise<string | null> {
  const [visit] = await db.select().from(visits).where(eq(visits.id, visitId)).limit(1);
  if (!visit?.hostId) return null;

  const [clash] = await db
    .select({ hostName: users.name, startsAt: visits.startsAt, endsAt: visits.endsAt })
    .from(visits)
    .innerJoin(users, eq(users.id, visits.hostId))
    .where(
      and(
        eq(visits.hostId, visit.hostId),
        ne(visits.familyId, visit.familyId),
        inArray(visits.status, ["booked", "rescheduled"]),
        lt(visits.startsAt, visit.endsAt),
        gt(visits.endsAt, visit.startsAt),
        visit.slotId ? or(isNull(visits.slotId), ne(visits.slotId, visit.slotId)) : undefined
      )
    )
    .orderBy(asc(visits.startsAt))
    .limit(1);
  return clash
    ? `${clash.hostName} also has another family from ${formatTimeNairobi(clash.startsAt)} to ${formatTimeNairobi(clash.endsAt)} that day, so someone may need to stand in.`
    : null;
}

/**
 * Decides where a visit goes and holds the place until `tx` ends: either in a visiting time
 * that still has room, or at a time of its own that does not get round a visiting time's limit.
 */
export async function reserveVisitPlace(
  tx: Tx,
  params: {
    type: VisitType;
    familyId: string;
    applicationId: string;
    slotId?: string | null;
    startsAt?: Date;
    endsAt?: Date;
    hostId: string | null;
    ignoreVisitId?: string;
    now: Date;
  }
): Promise<{ slotId: string | null; startsAt: Date; endsAt: Date; hostId: string | null }> {
  if (params.slotId) {
    // Locking the row makes two people booking the last place take turns.
    const [slot] = await tx
      .select()
      .from(visitSlots)
      .where(eq(visitSlots.id, params.slotId))
      .for("update")
      .limit(1);
    if (!slot) throw new NotFoundError("That visiting time no longer exists. Choose another.");
    if (slot.type !== params.type) {
      throw new Error(`That visiting time is not for a ${VISIT_TYPE_LABELS[params.type].toLowerCase()}.`);
    }
    if (!slot.isOpen) throw new Error("That visiting time is closed to new bookings. Choose another.");
    if (slot.startsAt <= params.now) {
      throw new Error("That visiting time has already started. Choose a later one.");
    }

    const booked = (await loadSlotVisits(tx, [slot.id])).filter((v) => v.id !== params.ignoreVisitId);
    if (booked.some((v) => v.applicationId === params.applicationId)) {
      throw new Error("This child is already booked at that time.");
    }
    if (countPlaces(slot.type, [...booked, { familyId: params.familyId }]) > slot.capacity) {
      throw new Error("That visiting time is full. Choose another.");
    }

    const hostId = slot.hostId ?? params.hostId;
    if (hostId) await requireActiveHost(tx, hostId);
    return { slotId: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, hostId };
  }

  const { startsAt, endsAt, hostId } = params;
  if (
    !startsAt ||
    !endsAt ||
    Number.isNaN(startsAt.getTime()) ||
    Number.isNaN(endsAt.getTime())
  ) {
    throw new Error("Choose a valid start and end date and time.");
  }
  if (startsAt <= params.now) throw new Error("A visit must be booked in the future.");
  if (endsAt <= startsAt) throw new Error("The visit end time must be after the start time.");

  const [overlapping] = await tx
    .select({ startsAt: visitSlots.startsAt })
    .from(visitSlots)
    .where(
      and(
        eq(visitSlots.type, params.type),
        lt(visitSlots.startsAt, endsAt),
        gt(visitSlots.endsAt, startsAt),
        hostId ? or(isNull(visitSlots.hostId), eq(visitSlots.hostId, hostId)) : undefined
      )
    )
    .limit(1);
  if (overlapping) {
    throw new Error(
      `There is a visiting time for this at ${formatTimeNairobi(overlapping.startsAt)} that day. Choose it from the list so its limit is kept, or pick a time that does not overlap it.`
    );
  }
  if (hostId) await requireActiveHost(tx, hostId);
  return { slotId: null, startsAt, endsAt, hostId };
}

/** Upcoming visiting times of one type, full ones included so staff can see why they are missing. */
export async function listBookableSlots(
  params: { type: VisitType; familyId: string; now?: Date },
  actor: SessionUser
): Promise<BookableSlot[]> {
  requireCalendar(actor);
  const now = params.now ?? new Date();
  const rows = await db
    .select({ slot: visitSlots, hostName: users.name })
    .from(visitSlots)
    .leftJoin(users, eq(users.id, visitSlots.hostId))
    .where(
      and(
        eq(visitSlots.type, params.type),
        eq(visitSlots.isOpen, true),
        gt(visitSlots.startsAt, now)
      )
    )
    .orderBy(asc(visitSlots.startsAt))
    .limit(MAX_SLOTS_AT_ONCE);
  const booked = await loadSlotVisits(db, rows.map((r) => r.slot.id));

  return rows.map(({ slot, hostName }) => {
    const own = booked.filter((b) => b.slotId === slot.id);
    return {
      id: slot.id,
      type: slot.type,
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
      capacity: slot.capacity,
      placesLeft: Math.max(0, slot.capacity - countPlaces(slot.type, own)),
      hostId: slot.hostId,
      hostName,
      note: slot.note,
      familyHasPlace:
        slot.type !== "assessment" && own.some((b) => b.familyId === params.familyId),
    };
  });
}

/**
 * Everything on the calendar between two Nairobi dates, inclusive. Officers see that other
 * officers' visits take up a place, but not whose they are.
 */
export async function getVisitCalendar(
  params: { from: string; to: string; hostId?: string; type?: VisitType },
  actor: SessionUser
): Promise<VisitCalendarData> {
  requireCalendar(actor);
  const start = nairobiDateTime(params.from, "00:00");
  const end = nairobiDateTime(addDays(params.to, 1), "00:00");

  const [cal, holidayRows, slotRows, visitRows] = await Promise.all([
    loadWorkingCalendarFromDb(),
    db.select().from(publicHolidays),
    db
      .select({ slot: visitSlots, hostName: users.name })
      .from(visitSlots)
      .leftJoin(users, eq(users.id, visitSlots.hostId))
      .where(
        and(
          gte(visitSlots.startsAt, start),
          lt(visitSlots.startsAt, end),
          params.type ? eq(visitSlots.type, params.type) : undefined
        )
      )
      .orderBy(asc(visitSlots.startsAt)),
    db
      .select({
        visit: visits,
        hostName: users.name,
        familyName: families.displayName,
        familyOwnerId: families.ownerId,
        applicationOwnerId: applications.ownerId,
        guardianName: guardians.name,
        childName: children.name,
      })
      .from(visits)
      .innerJoin(families, eq(families.id, visits.familyId))
      .innerJoin(applications, eq(applications.id, visits.applicationId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(guardians, eq(guardians.id, families.primaryGuardianId))
      .leftJoin(users, eq(users.id, visits.hostId))
      .where(
        and(
          ne(visits.status, "cancelled"),
          gte(visits.startsAt, start),
          lt(visits.startsAt, end),
          params.type ? eq(visits.type, params.type) : undefined
        )
      )
      .orderBy(asc(visits.startsAt)),
  ]);

  const seesAll = hasCapability(actor.role, "family.view_all");
  const toBooking = (r: (typeof visitRows)[number]): CalendarBooking => {
    const looksAfter =
      seesAll || r.familyOwnerId === actor.id || r.applicationOwnerId === actor.id;
    const canOpenFamily = looksAfter || r.familyOwnerId === null;
    const isHost = r.visit.hostId === actor.id;
    return {
      visitId: r.visit.id,
      slotId: r.visit.slotId,
      type: r.visit.type,
      startsAt: r.visit.startsAt.toISOString(),
      endsAt: r.visit.endsAt.toISOString(),
      status: r.visit.status,
      hostId: r.visit.hostId,
      hostName: r.hostName,
      family:
        canOpenFamily || isHost
          ? {
              id: r.visit.familyId,
              guardianName: r.guardianName ?? r.familyName,
              childName: r.childName,
              notes: r.visit.notes,
            }
          : null,
      canOpenFamily,
      canMark: looksAfter || isHost,
    };
  };

  const slots: CalendarSlot[] = [];
  for (const { slot, hostName } of slotRows) {
    const own = visitRows.filter((r) => r.visit.slotId === slot.id);
    if (
      params.hostId &&
      slot.hostId !== params.hostId &&
      !own.some((r) => r.visit.hostId === params.hostId)
    ) {
      continue;
    }
    slots.push({
      id: slot.id,
      type: slot.type,
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
      capacity: slot.capacity,
      taken: countPlaces(slot.type, own.map((r) => ({ familyId: r.visit.familyId }))),
      isOpen: slot.isOpen,
      hostId: slot.hostId,
      hostName,
      note: slot.note,
      bookings: own.map(toBooking),
    });
  }

  const holidayNames = new Map(holidayRows.map((h) => [String(h.holidayDate), h.name]));
  const days = [];
  for (let ymd = params.from; ymd <= params.to; ymd = addDays(ymd, 1)) {
    days.push({
      ymd,
      isClosed: !isWorkingDay(ymd, cal),
      holidayName: holidayNames.get(ymd) ?? null,
    });
  }

  return {
    days,
    slots,
    otherVisits: visitRows
      .filter((r) => !r.visit.slotId && (!params.hostId || r.visit.hostId === params.hostId))
      .map(toBooking),
  };
}

export type SlotRepeat = "none" | "weekly" | "school_days";

/**
 * Adds one visiting time, or a repeating set. Repeats leave out days the school is closed,
 * public holidays, and times that clash with a visiting time already there.
 */
export async function createVisitSlots(params: {
  type: VisitType;
  date: string;
  startTime: string;
  endTime: string;
  capacity: number;
  hostId?: string | null;
  note?: string;
  repeat: SlotRepeat;
  until?: string;
  actor: SessionUser;
  now?: Date;
}): Promise<{ created: number; skippedClosed: number; skippedClash: number; closedDay: boolean }> {
  requireManageSlots(params.actor);
  const now = params.now ?? new Date();
  const hostId = params.hostId || null;

  if (params.endTime <= params.startTime) {
    throw new Error("The end time must be after the start time.");
  }
  if (nairobiDateTime(params.date, params.startTime) <= now) {
    throw new Error("Choose a date and time in the future.");
  }
  const lastAllowed = addDays(toNairobiYmd(now), MAX_DAYS_AHEAD);
  const until = params.repeat === "none" ? params.date : params.until;
  if (!until || until < params.date) {
    throw new Error("Choose a last date on or after the first date.");
  }
  if (until > lastAllowed) {
    throw new Error("Visiting times can be added up to one year ahead.");
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('visit_slots_create'))`);
    if (hostId) await requireActiveHost(tx, hostId);
    const cal = await loadWorkingCalendarFromDb(tx);

    const wanted: Array<{ startsAt: Date; endsAt: Date }> = [];
    let skippedClosed = 0;
    const step = params.repeat === "weekly" ? 7 : 1;
    for (let ymd = params.date; ymd <= until; ymd = addDays(ymd, step)) {
      if (params.repeat !== "none" && !isWorkingDay(ymd, cal)) {
        // Weekends are not worth reporting when repeating on school days; holidays are.
        if (params.repeat === "weekly" || cal.holidays.has(ymd)) skippedClosed += 1;
        continue;
      }
      wanted.push({
        startsAt: nairobiDateTime(ymd, params.startTime),
        endsAt: nairobiDateTime(ymd, params.endTime),
      });
    }
    if (wanted.length === 0) {
      throw new Error("The school is closed on every one of those days.");
    }
    if (wanted.length > MAX_SLOTS_AT_ONCE) {
      throw new Error(
        `That would add ${wanted.length} visiting times. Choose an earlier last date, for ${MAX_SLOTS_AT_ONCE} or fewer.`
      );
    }

    // One host cannot run two visiting times at once; without a host, only the same type clashes.
    const existing = await tx
      .select({ startsAt: visitSlots.startsAt, endsAt: visitSlots.endsAt })
      .from(visitSlots)
      .where(
        and(
          lt(visitSlots.startsAt, wanted[wanted.length - 1].endsAt),
          gt(visitSlots.endsAt, wanted[0].startsAt),
          hostId
            ? eq(visitSlots.hostId, hostId)
            : and(isNull(visitSlots.hostId), eq(visitSlots.type, params.type))
        )
      );
    const free = wanted.filter(
      (w) => !existing.some((e) => e.startsAt < w.endsAt && e.endsAt > w.startsAt)
    );
    if (free.length === 0) {
      throw new Error("There is already a visiting time then. Change that one, or choose another time.");
    }

    await tx.insert(visitSlots).values(
      free.map((f) => ({
        type: params.type,
        startsAt: f.startsAt,
        endsAt: f.endsAt,
        capacity: params.capacity,
        hostId,
        note: params.note?.trim() || null,
        createdBy: params.actor.id,
      }))
    );
    return {
      created: free.length,
      skippedClosed,
      skippedClash: wanted.length - free.length,
      closedDay: params.repeat === "none" && !isWorkingDay(params.date, cal),
    };
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "visit_slot.create",
    entityType: "visit_slot",
    afterJson: {
      type: params.type,
      date: params.date,
      startTime: params.startTime,
      endTime: params.endTime,
      capacity: params.capacity,
      hostId,
      repeat: params.repeat,
      until,
      created: result.created,
    },
  });
  return result;
}

async function lockSlot(tx: Tx, slotId: string): Promise<SlotRow> {
  const [slot] = await tx
    .select()
    .from(visitSlots)
    .where(eq(visitSlots.id, slotId))
    .for("update")
    .limit(1);
  if (!slot) throw new NotFoundError("Visiting time not found.");
  return slot;
}

/** Changes the places, host or note, or closes a visiting time to new bookings. */
export async function updateVisitSlot(params: {
  slotId: string;
  capacity?: number;
  hostId?: string | null;
  note?: string;
  isOpen?: boolean;
  actor: SessionUser;
  now?: Date;
}) {
  requireManageSlots(params.actor);
  const now = params.now ?? new Date();

  const { before, after } = await db.transaction(async (tx) => {
    const slot = await lockSlot(tx, params.slotId);
    if (slot.startsAt <= now) {
      throw new Error("This visiting time has started, so it can no longer be changed.");
    }

    const taken = countPlaces(slot.type, await loadSlotVisits(tx, [slot.id]));
    if (params.capacity !== undefined && params.capacity !== slot.capacity && params.capacity < taken) {
      throw new Error(
        `${taken} ${placeUnit(slot.type, taken)} already booked, so there cannot be fewer than ${taken} places.`
      );
    }

    const hostId = params.hostId === undefined ? slot.hostId : params.hostId || null;
    if (hostId && hostId !== slot.hostId) {
      await requireActiveHost(tx, hostId);
      const [otherSlot] = await tx
        .select({ startsAt: visitSlots.startsAt })
        .from(visitSlots)
        .where(
          and(
            eq(visitSlots.hostId, hostId),
            ne(visitSlots.id, slot.id),
            lt(visitSlots.startsAt, slot.endsAt),
            gt(visitSlots.endsAt, slot.startsAt)
          )
        )
        .limit(1);
      if (otherSlot) {
        throw new Error(
          `That host already has a visiting time at ${formatTimeNairobi(otherSlot.startsAt)}.`
        );
      }
      if (taken > 0) {
        // The families already booked are met by the new host.
        await tx
          .update(visits)
          .set({ hostId })
          .where(
            and(eq(visits.slotId, slot.id), inArray(visits.status, ["booked", "rescheduled"]))
          );
      }
    }

    const [updated] = await tx
      .update(visitSlots)
      .set({
        capacity: params.capacity ?? slot.capacity,
        hostId,
        note: params.note === undefined ? slot.note : params.note.trim() || null,
        isOpen: params.isOpen ?? slot.isOpen,
        updatedAt: now,
      })
      .where(eq(visitSlots.id, slot.id))
      .returning();
    return { before: slot, after: updated };
  });

  const pick = (s: SlotRow) => ({
    capacity: s.capacity,
    hostId: s.hostId,
    note: s.note,
    isOpen: s.isOpen,
  });
  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "visit_slot.update",
    entityType: "visit_slot",
    entityId: after.id,
    beforeJson: pick(before),
    afterJson: pick(after),
  });
  return after;
}

export async function deleteVisitSlot(params: { slotId: string; actor: SessionUser }) {
  requireManageSlots(params.actor);
  const removed = await db.transaction(async (tx) => {
    const slot = await lockSlot(tx, params.slotId);
    if ((await loadSlotVisits(tx, [slot.id])).length > 0) {
      throw new Error(
        "Families are booked at this time, so it cannot be removed. Close it to new bookings instead, or reschedule them first."
      );
    }
    await tx.delete(visitSlots).where(eq(visitSlots.id, slot.id));
    return slot;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "visit_slot.delete",
    entityType: "visit_slot",
    entityId: removed.id,
    beforeJson: {
      type: removed.type,
      startsAt: formatDateTimeNairobi(removed.startsAt),
      capacity: removed.capacity,
      hostId: removed.hostId,
    },
  });
}
