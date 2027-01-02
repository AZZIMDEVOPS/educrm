"use client";

import React, { useEffect, useState } from "react";
import { Button, Card, Input, Select } from "@/components/ui/primitives";
import { formatDateTimeNairobi, formatPhoneDisplay, formatTimeNairobi } from "@/lib/format";
import {
  placeUnit,
  VISIT_TYPE_LABELS,
  VISIT_TYPES,
  type CalendarSlot,
  type VisitType,
} from "@/lib/visits";

type Staff = Array<{ id: string; name: string }>;

const LABEL = "block text-[14px] font-medium mb-1.5";

export async function sendJson(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error ?? "Could not save. Please try again." };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Could not reach PREMIUM EDUCATIONAL INSTITUTION CRM. Check your connection and try again." };
  }
}

function ErrorNote({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div
      role="alert"
      className="rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]"
    >
      {text}
    </div>
  );
}

function slotTitle(slot: CalendarSlot): string {
  return `${VISIT_TYPE_LABELS[slot.type]}, ${formatDateTimeNairobi(slot.startsAt)} to ${formatTimeNairobi(slot.endsAt)}`;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function AddSlotsPanel({
  staff,
  defaultDate,
  onClose,
  onSaved,
}: {
  staff: Staff;
  defaultDate: string;
  onClose: () => void;
  onSaved: (message: string, firstDate: string) => void;
}) {
  const [type, setType] = useState<VisitType>("tour");
  const [date, setDate] = useState(defaultDate);
  const [startTime, setStartTime] = useState("10:00");
  const [endTime, setEndTime] = useState("11:00");
  const [capacity, setCapacity] = useState("5");
  const [hostId, setHostId] = useState("");
  const [note, setNote] = useState("");
  const [repeat, setRepeat] = useState<"none" | "weekly" | "school_days">("none");
  const [until, setUntil] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const res = await sendJson("/api/visit-slots", "POST", {
      type,
      date,
      startTime,
      endTime,
      capacity: Number(capacity),
      hostId: hostId || null,
      note: note.trim() || undefined,
      repeat,
      until: repeat === "none" ? undefined : until,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const { created, skippedClosed, skippedClash, closedDay } = res.data as {
      created: number;
      skippedClosed: number;
      skippedClash: number;
      closedDay: boolean;
    };
    const parts = [`Added ${count(created, "visiting time", "visiting times")}.`];
    if (skippedClosed > 0) {
      parts.push(`Left out ${count(skippedClosed, "day", "days")} when the school is closed.`);
    }
    if (skippedClash > 0) {
      parts.push(
        `Left out ${count(skippedClash, "day", "days")} that already had a visiting time then.`
      );
    }
    if (closedDay) parts.push("The school is normally closed that day.");
    onSaved(parts.join(" "), date);
  }

  return (
    <Card className="!p-5 md:!p-6 border-[#2457C5]">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">Add visiting times</h2>
      <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-4">
        Officers book families into these until the places run out.
      </p>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <ErrorNote text={error} />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="slot-type" className={LABEL}>
              Visit type
            </label>
            <Select
              id="slot-type"
              value={type}
              onChange={(e) => setType(e.target.value as VisitType)}
            >
              {VISIT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {VISIT_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="slot-date" className={LABEL}>
              {repeat === "none" ? "Date" : "First date"}
            </label>
            <Input
              id="slot-date"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="slot-start" className={LABEL}>
              Start time
            </label>
            <Input
              id="slot-start"
              type="time"
              required
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="slot-end" className={LABEL}>
              End time
            </label>
            <Input
              id="slot-end"
              type="time"
              required
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="slot-capacity" className={LABEL}>
              Places ({placeUnit(type, 2)})
            </label>
            <Input
              id="slot-capacity"
              type="number"
              inputMode="numeric"
              required
              min={1}
              max={500}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="slot-host" className={LABEL}>
              Host
            </label>
            <Select id="slot-host" value={hostId} onChange={(e) => setHostId(e.target.value)}>
              <option value="">Chosen when booking</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="slot-repeat" className={LABEL}>
              Repeat
            </label>
            <Select
              id="slot-repeat"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value as typeof repeat)}
            >
              <option value="none">Does not repeat</option>
              <option value="weekly">Every week on this day</option>
              <option value="school_days">Every day the school is open</option>
            </Select>
          </div>
          {repeat !== "none" && (
            <div>
              <label htmlFor="slot-until" className={LABEL}>
                Last date
              </label>
              <Input
                id="slot-until"
                type="date"
                required
                min={date}
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </div>
          )}
        </div>
        <div>
          <label htmlFor="slot-note" className={LABEL}>
            Note for staff <span className="font-normal text-[#777777]">optional</span>
          </label>
          <Input
            id="slot-note"
            maxLength={200}
            placeholder="e.g. Meet at main reception"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving..." : "Add visiting times"}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function EditSlotPanel({
  slot,
  staff,
  onClose,
  onSaved,
}: {
  slot: CalendarSlot;
  staff: Staff;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [capacity, setCapacity] = useState(String(slot.capacity));
  const [hostId, setHostId] = useState(slot.hostId ?? "");
  const [note, setNote] = useState(slot.note ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(method: "PATCH" | "DELETE", body: unknown, message: string) {
    setError("");
    setBusy(true);
    const res = await sendJson(`/api/visit-slots/${slot.id}`, method, body);
    setBusy(false);
    if (res.ok) onSaved(message);
    else setError(res.error);
  }

  return (
    <Card className="!p-5 md:!p-6 border-[#2457C5]">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">Change visiting time</h2>
      <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-4">{slotTitle(slot)}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(
            "PATCH",
            {
              capacity: Number(capacity),
              // A host who has left is not in the list; leave them until someone new is chosen.
              hostId: hostId === (slot.hostId ?? "") ? undefined : hostId || null,
              note,
            },
            "Visiting time saved."
          );
        }}
        className="flex flex-col gap-4"
      >
        <ErrorNote text={error} />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="edit-slot-capacity" className={LABEL}>
              Places ({placeUnit(slot.type, 2)})
            </label>
            <Input
              id="edit-slot-capacity"
              type="number"
              inputMode="numeric"
              required
              min={1}
              max={500}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="edit-slot-host" className={LABEL}>
              Host
            </label>
            <Select id="edit-slot-host" value={hostId} onChange={(e) => setHostId(e.target.value)}>
              <option value="">Chosen when booking</option>
              {slot.hostId && !staff.some((s) => s.id === slot.hostId) && (
                <option value={slot.hostId}>{slot.hostName} (no longer active)</option>
              )}
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="edit-slot-note" className={LABEL}>
              Note for staff <span className="font-normal text-[#777777]">optional</span>
            </label>
            <Input
              id="edit-slot-note"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            Save
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void send(
                "PATCH",
                { isOpen: !slot.isOpen },
                slot.isOpen
                  ? "Closed to new bookings. Families already booked keep their place."
                  : "Open for bookings again."
              )
            }
          >
            {slot.isOpen ? "Close to new bookings" : "Open for bookings"}
          </Button>
          {slot.bookings.length === 0 && (
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => void send("DELETE", undefined, "Visiting time removed.")}
            >
              Remove
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
        <p className="text-[12px] leading-[18px] text-[#777777] m-0">
          To move it to another time, reschedule the families booked, then remove it and add a new one.
        </p>
      </form>
    </Card>
  );
}

interface FamilyResult {
  id: string;
  primaryGuardianName: string;
  primaryPhone: string;
  children: Array<{ applicationId: string; childName: string; gradeName: string }>;
}

export function BookFamilyPanel({
  slot,
  staff,
  onClose,
  onSaved,
}: {
  slot: CalendarSlot;
  staff: Staff;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FamilyResult[] | null>(null);
  const [chosen, setChosen] = useState<{
    familyId: string;
    applicationId: string;
    label: string;
  } | null>(null);
  const [hostId, setHostId] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const q = query.trim();
    setResults(null);
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/families?q=${encodeURIComponent(q)}`);
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (current) setResults((data.families as FamilyResult[]).slice(0, 8));
      } catch {
        if (current) setError("Could not search families. Please try again.");
      }
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) {
      setError("Search for the family and choose the child.");
      return;
    }
    setError("");
    setBusy(true);
    const res = await sendJson(`/api/families/${chosen.familyId}/visits`, "POST", {
      applicationId: chosen.applicationId,
      type: slot.type,
      slotId: slot.id,
      hostId: hostId || undefined,
      notes: notes.trim() || undefined,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onSaved(
      [`${chosen.label} booked. Confirm it with them from My day.`, res.data.notice]
        .filter(Boolean)
        .join(" ")
    );
  }

  return (
    <Card className="!p-5 md:!p-6 border-[#2457C5]">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">Book a family</h2>
      <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-4">{slotTitle(slot)}</p>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <ErrorNote text={error} />
        {chosen ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[8px] bg-[#EDF2FC] px-3.5 py-2.5 text-[14px]">
            <strong className="font-semibold">{chosen.label}</strong>
            <button
              type="button"
              onClick={() => setChosen(null)}
              className="min-h-[32px] bg-transparent border-0 p-0 text-[13px] font-medium text-[#2457C5] cursor-pointer hover:underline"
            >
              Change
            </button>
          </div>
        ) : (
          <div>
            <label htmlFor="book-search" className={LABEL}>
              Find the family
            </label>
            <Input
              id="book-search"
              type="search"
              autoFocus
              placeholder="Parent, child, phone or reference"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {results && results.length === 0 && (
              <p className="text-[13px] text-[#777777] mt-2 mb-0">No family found.</p>
            )}
            {results && results.length > 0 && (
              <ul className="list-none m-0 mt-2 p-0 divide-y divide-[#E8E8ED] border border-[#E8E8ED] rounded-[8px]">
                {results.flatMap((f) =>
                  f.children.map((c) => (
                    <li key={c.applicationId}>
                      <button
                        type="button"
                        onClick={() => {
                          setError("");
                          setChosen({
                            familyId: f.id,
                            applicationId: c.applicationId,
                            label: `${f.primaryGuardianName} and ${c.childName}`,
                          });
                        }}
                        className="w-full min-h-[48px] px-3.5 py-2 text-left bg-white hover:bg-[#F5F5F7] border-0 rounded-[8px] cursor-pointer text-[14px]"
                      >
                        <span className="font-medium">
                          {f.primaryGuardianName} and {c.childName}
                        </span>
                        <span className="block text-[12px] text-[#777777]">
                          {c.gradeName} · {formatPhoneDisplay(f.primaryPhone)}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {!slot.hostId && (
            <div>
              <label htmlFor="book-host" className={LABEL}>
                Staff host
              </label>
              <Select id="book-host" value={hostId} onChange={(e) => setHostId(e.target.value)}>
                <option value="">Myself</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div>
            <label htmlFor="book-notes" className={LABEL}>
              Notes <span className="font-normal text-[#777777]">optional</span>
            </label>
            <Input
              id="book-notes"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving..." : "Book visit"}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
