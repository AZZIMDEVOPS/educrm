"use client";

import React, { useEffect, useRef, useState } from "react";
import { Input, Select } from "@/components/ui/primitives";
import { formatTimeNairobi, formatWeekdayDateNairobi } from "@/lib/format";
import {
  nairobiDateTime,
  VISIT_TYPE_LABELS,
  type BookableSlot,
  type VisitType,
} from "@/lib/visits";

export interface VisitTimeValue {
  /** A visiting time's id, "other" for a time of its own, or "" while nothing is chosen. */
  choice: string;
  date: string;
  start: string;
  end: string;
  hostId: string;
}

export const EMPTY_VISIT_TIME: VisitTimeValue = {
  choice: "",
  date: "",
  start: "10:00",
  end: "11:00",
  hostId: "",
};

export function visitTimeError(v: VisitTimeValue): string | null {
  if (!v.choice) return "Choose a visiting time, or another date and time.";
  if (v.choice === "other" && (!v.date || !v.start || !v.end)) {
    return "Choose a date, start time, and end time.";
  }
  return null;
}

export function visitTimePayload(v: VisitTimeValue) {
  const hostId = v.hostId || undefined;
  if (v.choice !== "other") return { slotId: v.choice, hostId };
  return {
    startsAt: nairobiDateTime(v.date, v.start).toISOString(),
    endsAt: nairobiDateTime(v.date, v.end).toISOString(),
    hostId,
  };
}

function placesText(slot: BookableSlot): string {
  if (slot.familyHasPlace) return "this family has a place";
  if (slot.placesLeft === 0) return "full";
  return `${slot.placesLeft} of ${slot.capacity} ${slot.capacity === 1 ? "place" : "places"} left`;
}

/** Chooses when a visit happens: one of the calendar's visiting times, or any other time. */
export function VisitTimeFields({
  type,
  familyId,
  staff,
  rescheduling,
  value,
  onChange,
}: {
  type: VisitType;
  familyId: string;
  staff: Array<{ id: string; name: string }>;
  rescheduling?: { slotId: string | null; hostName: string };
  value: VisitTimeValue;
  onChange: React.Dispatch<React.SetStateAction<VisitTimeValue>>;
}) {
  const [slots, setSlots] = useState<BookableSlot[] | null>(null);
  const [failed, setFailed] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    let current = true;
    setSlots(null);
    setFailed(false);
    onChangeRef.current((v) => ({ ...v, choice: "" }));
    fetch(`/api/visit-slots?type=${type}&familyId=${familyId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data: { slots: BookableSlot[] } = await res.json();
        if (!current) return;
        setSlots(data.slots);
        if (data.slots.length === 0) onChangeRef.current((v) => ({ ...v, choice: "other" }));
      })
      .catch(() => {
        if (!current) return;
        setSlots([]);
        setFailed(true);
        onChangeRef.current((v) => ({ ...v, choice: "other" }));
      });
    return () => {
      current = false;
    };
  }, [type, familyId]);

  const chosen = slots?.find((s) => s.id === value.choice);
  const label = "block text-[14px] font-medium mb-1.5";

  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor="visit-time" className={label}>
          {rescheduling ? "New time" : "When"}
        </label>
        <Select
          id="visit-time"
          disabled={slots === null}
          value={value.choice}
          onChange={(e) => onChange((v) => ({ ...v, choice: e.target.value }))}
        >
          <option value="">{slots === null ? "Loading visiting times..." : "Choose a time"}</option>
          {(slots ?? []).map((s) => {
            const isCurrent = s.id === rescheduling?.slotId;
            return (
              <option
                key={s.id}
                value={s.id}
                disabled={isCurrent || (s.placesLeft === 0 && !s.familyHasPlace)}
              >
                {formatWeekdayDateNairobi(s.startsAt)}, {formatTimeNairobi(s.startsAt)} to{" "}
                {formatTimeNairobi(s.endsAt)} ({isCurrent ? "current time" : placesText(s)})
              </option>
            );
          })}
          <option value="other">Another date and time</option>
        </Select>
        {slots?.length === 0 && (
          <p className="text-[12px] leading-[18px] text-[#777777] mt-1.5 mb-0">
            {failed
              ? "Could not load the visiting times. You can still choose a date and time."
              : `No visiting times are set up for a ${VISIT_TYPE_LABELS[type].toLowerCase()}, so choose a date and time.`}
          </p>
        )}
        {chosen && (chosen.hostName || chosen.note) && (
          <p className="text-[13px] leading-[20px] text-[#777777] mt-1.5 mb-0">
            {[chosen.hostName && `Host: ${chosen.hostName}`, chosen.note].filter(Boolean).join(" · ")}
          </p>
        )}
      </div>

      {value.choice === "other" && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="visit-date" className={label}>
              Date
            </label>
            <Input
              id="visit-date"
              type="date"
              required
              value={value.date}
              onChange={(e) => onChange((v) => ({ ...v, date: e.target.value }))}
            />
          </div>
          <div>
            <label htmlFor="visit-start" className={label}>
              Start time
            </label>
            <Input
              id="visit-start"
              type="time"
              required
              value={value.start}
              onChange={(e) => onChange((v) => ({ ...v, start: e.target.value }))}
            />
          </div>
          <div>
            <label htmlFor="visit-end" className={label}>
              End time
            </label>
            <Input
              id="visit-end"
              type="time"
              required
              value={value.end}
              onChange={(e) => onChange((v) => ({ ...v, end: e.target.value }))}
            />
          </div>
        </div>
      )}

      {(value.choice === "other" || (chosen && !chosen.hostId)) && (
        <div className="sm:max-w-[320px]">
          <label htmlFor="visit-host" className={label}>
            Staff host
          </label>
          <Select
            id="visit-host"
            value={value.hostId}
            onChange={(e) => onChange((v) => ({ ...v, hostId: e.target.value }))}
          >
            <option value="">
              {rescheduling ? `Keep the same host (${rescheduling.hostName})` : "Myself"}
            </option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
      )}
    </div>
  );
}
