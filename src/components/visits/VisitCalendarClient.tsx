"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button, Card, Select, Skeleton, StatusPill } from "@/components/ui/primitives";
import { formatTimeNairobi } from "@/lib/format";
import {
  addDays,
  addMonths,
  calendarRange,
  placeUnit,
  toNairobiYmd,
  VISIT_TYPE_LABELS,
  VISIT_TYPES,
  type CalendarBooking,
  type CalendarDay,
  type CalendarSlot,
  type CalendarView,
  type VisitCalendarData,
} from "@/lib/visits";
import { AddSlotsPanel, BookFamilyPanel, EditSlotPanel, sendJson } from "./SlotPanels";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";

type Entry =
  | { kind: "slot"; startsAt: string; slot: CalendarSlot }
  | { kind: "visit"; startsAt: string; visit: CalendarBooking };

type Panel =
  | null
  | { kind: "add" }
  | { kind: "edit"; slot: CalendarSlot }
  | { kind: "book"; slot: CalendarSlot };

const VIEWS: Array<{ key: CalendarView; label: string }> = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

const TYPE_ACCENT: Record<string, string> = {
  tour: "border-l-[#2457C5]",
  meeting: "border-l-[#2457C5]",
  assessment: "border-l-[#2457C5]",
};

const STATUS_PILLS: Record<string, { tone: "done" | "overdue"; label: string }> = {
  attended: { tone: "done", label: "Arrived" },
  no_show: { tone: "overdue", label: "No-show" },
};

function formatYmd(ymd: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(
    new Date(`${ymd}T00:00:00Z`)
  );
}

function rangeTitle(view: CalendarView, date: string): string {
  if (view === "day") {
    return formatYmd(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }
  if (view === "month") return formatYmd(date, { month: "long", year: "numeric" });
  const { from, to } = calendarRange("week", date);
  return `${formatYmd(from, { day: "numeric", month: "short" })} to ${formatYmd(to, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** "2:00 to 3:00 PM", or "11:00 AM to 1:00 PM" when it crosses noon. */
function timeRange(startsAt: string, endsAt: string): string {
  const [start, end] = [formatTimeNairobi(startsAt), formatTimeNairobi(endsAt)];
  return `${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start} to ${end}`;
}

function slotState(slot: CalendarSlot): { tone: "on_track" | "due_soon" | "info"; label: string } {
  if (!slot.isOpen) return { tone: "on_track", label: "Closed" };
  if (slot.taken >= slot.capacity) return { tone: "due_soon", label: "Full" };
  const left = slot.capacity - slot.taken;
  return { tone: "info", label: `${left} left` };
}

export function VisitCalendarClient({
  today,
  initialView,
  initialDate,
  staff,
  canManageSlots,
}: {
  today: string;
  initialView: CalendarView;
  initialDate: string;
  staff: Array<{ id: string; name: string }>;
  canManageSlots: boolean;
}) {
  const [view, setView] = useState(initialView);
  const [date, setDate] = useState(initialDate);
  const [host, setHost] = useState("");
  const [type, setType] = useState("");
  const [data, setData] = useState<VisitCalendarData | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const requestRef = useRef(0);
  const topRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    const params = new URLSearchParams(calendarRange(view, date));
    if (host) params.set("host", host);
    if (type) params.set("type", type);
    try {
      const res = await fetch(`/api/visit-calendar?${params}`);
      const json = await res.json().catch(() => ({}));
      if (request !== requestRef.current) return;
      if (!res.ok) {
        setMsg({ type: "err", text: json.error ?? "Could not load the calendar." });
        return;
      }
      setData(json);
    } catch {
      if (request !== requestRef.current) return;
      setMsg({
        type: "err",
        text: "Could not reach PREMIUM EDUCATIONAL INSTITUTION CRM. Check your connection and reload the page.",
      });
    }
  }, [view, date, host, type]);

  useEffect(() => {
    setData(null);
    window.history.replaceState(null, "", `/visits?view=${view}&date=${date}`);
    void load();
  }, [load, view, date]);

  useEffect(() => {
    if (panel) topRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [panel]);

  function move(direction: 1 | -1) {
    setMsg(null);
    setDate((d) =>
      view === "month" ? addMonths(d, direction) : addDays(d, direction * (view === "week" ? 7 : 1))
    );
  }

  function openDay(ymd: string) {
    setMsg(null);
    setDate(ymd);
    setView("day");
  }

  function handleSaved(text: string, goTo?: string) {
    setPanel(null);
    setMsg({ type: "ok", text });
    if (goTo && !data?.days.some((d) => d.ymd === goTo)) setDate(goTo);
    else void load();
  }

  async function mark(visit: CalendarBooking, status: "attended" | "no_show") {
    setMsg(null);
    setMarkingId(visit.visitId);
    const res = await sendJson(`/api/visits/${visit.visitId}`, "PATCH", { status });
    setMarkingId(null);
    if (!res.ok) {
      setMsg({ type: "err", text: res.error });
      return;
    }
    setMsg({
      type: "ok",
      text: `${visit.family?.guardianName ?? "Visit"} marked as ${status === "attended" ? "arrived" : "a no-show"} and added to the family history.`,
    });
    await load();
  }

  const entriesByDay = new Map<string, Entry[]>();
  if (data) {
    const all: Entry[] = [
      ...data.slots.map((slot) => ({ kind: "slot" as const, startsAt: slot.startsAt, slot })),
      ...data.otherVisits.map((visit) => ({
        kind: "visit" as const,
        startsAt: visit.startsAt,
        visit,
      })),
    ].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    for (const entry of all) {
      const ymd = toNairobiYmd(entry.startsAt);
      entriesByDay.set(ymd, [...(entriesByDay.get(ymd) ?? []), entry]);
    }
  }
  const isEmpty = data !== null && entriesByDay.size === 0;

  function renderBooking(b: CalendarBooking) {
    const pill = STATUS_PILLS[b.status];
    const now = Date.now();
    const starts = new Date(b.startsAt).getTime();
    const waiting = b.status === "booked" || b.status === "rescheduled";
    return (
      <div key={b.visitId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 text-[13px] leading-[20px]">
          {b.family === null ? (
            <span className="text-[#777777]">Another officer&rsquo;s family</span>
          ) : b.canOpenFamily ? (
            <Link
              href={`/families/${b.family.id}`}
              className="font-medium !text-[#1D1D1F] no-underline hover:underline"
            >
              {b.family.guardianName} and {b.family.childName}
            </Link>
          ) : (
            <span className="font-medium">
              {b.family.guardianName} and {b.family.childName}
            </span>
          )}
          {view === "day" && b.family?.notes && (
            <div className="text-[12px] leading-[18px] text-[#777777]">{b.family.notes}</div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pill && <StatusPill tone={pill.tone} label={pill.label} />}
          {b.canOpenFamily && b.status !== "no_show" && (
            <ConvertToApplicationButton
              applicationId={b.visitId}
              label="Turn into Application"
              variant="subtle"
              size="sm"
            />
          )}
        </div>
        {view === "day" && waiting && b.canMark && now >= starts - 30 * 60 * 1000 && (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              className="!min-h-[40px] !px-3 !text-[13px]"
              disabled={markingId === b.visitId}
              onClick={() => void mark(b, "attended")}
            >
              Arrived
            </Button>
            {now >= starts && (
              <Button
                type="button"
                variant="ghost"
                className="!min-h-[40px] !px-3 !text-[13px]"
                disabled={markingId === b.visitId}
                onClick={() => void mark(b, "no_show")}
              >
                No-show
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderEntry(entry: Entry) {
    const item = entry.kind === "slot" ? entry.slot : entry.visit;
    const slot = entry.kind === "slot" ? entry.slot : null;
    const state = slot ? slotState(slot) : null;
    const upcoming = new Date(item.startsAt).getTime() > Date.now();
    return (
      <li
        key={slot ? slot.id : entry.kind === "visit" ? entry.visit.visitId : undefined}
        className={`flex flex-col gap-1.5 rounded-[8px] border border-[#E8E8ED] border-l-4 bg-white p-2.5 ${TYPE_ACCENT[item.type]} ${
          slot && !slot.isOpen ? "!bg-[#F5F5F7]" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <strong className="text-[13px] leading-[20px] font-semibold">
            {timeRange(item.startsAt, item.endsAt)}
          </strong>
          {state && upcoming && <StatusPill tone={state.tone} label={state.label} showIcon={false} />}
        </div>
        <div className="text-[13px] leading-[20px]">{VISIT_TYPE_LABELS[item.type]}</div>
        <div className="text-[12px] leading-[18px] text-[#777777]">
          {slot && (
            <div>
              {slot.taken} of {slot.capacity} {placeUnit(slot.type, slot.capacity)} booked
            </div>
          )}
          {item.hostName && <div>Host: {item.hostName}</div>}
          {slot?.note && <div>{slot.note}</div>}
        </div>
        {slot ? (
          slot.bookings.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-[#E8E8ED] pt-1.5">
              {slot.bookings.map(renderBooking)}
            </div>
          )
        ) : (
          entry.kind === "visit" && renderBooking(entry.visit)
        )}
        {slot && upcoming && (
          <div className="flex flex-wrap gap-x-4">
            {slot.isOpen && (slot.taken < slot.capacity || slot.type !== "assessment") && (
              <button
                type="button"
                aria-label={`Book a family, ${VISIT_TYPE_LABELS[slot.type]} at ${formatTimeNairobi(slot.startsAt)}`}
                onClick={() => {
                  setMsg(null);
                  setPanel({ kind: "book", slot });
                }}
                className="min-h-[36px] bg-transparent border-0 p-0 text-left text-[13px] font-medium text-[#2457C5] cursor-pointer hover:underline"
              >
                {slot.taken < slot.capacity ? "Book a family" : "Add a brother or sister"}
              </button>
            )}
            {canManageSlots && (
              <button
                type="button"
                aria-label={`Change ${VISIT_TYPE_LABELS[slot.type]} at ${formatTimeNairobi(slot.startsAt)}`}
                onClick={() => {
                  setMsg(null);
                  setPanel({ kind: "edit", slot });
                }}
                className="min-h-[36px] bg-transparent border-0 p-0 text-left text-[13px] font-medium text-[#777777] cursor-pointer hover:underline"
              >
                Change
              </button>
            )}
          </div>
        )}
      </li>
    );
  }

  function closedText(day: CalendarDay): string | null {
    return day.holidayName ?? (day.isClosed ? "School closed" : null);
  }

  function renderDays(days: CalendarDay[]) {
    return (
      <div className={view === "week" ? "grid gap-3 xl:grid-cols-7 xl:gap-2" : ""}>
        {days.map((day) => {
          const entries = entriesByDay.get(day.ymd) ?? [];
          const closed = closedText(day);
          return (
            <section
              key={day.ymd}
              aria-label={formatYmd(day.ymd, { weekday: "long", day: "numeric", month: "long" })}
              className={`min-w-0 rounded-[12px] border p-3 xl:p-2 ${
                day.ymd === today ? "border-[#2457C5]" : "border-[#E8E8ED]"
              } ${day.isClosed ? "bg-[#EFEFF4]" : "bg-white"}`}
            >
              {view === "week" && (
                <button
                  type="button"
                  onClick={() => openDay(day.ymd)}
                  className={`min-h-[32px] bg-transparent border-0 p-0 text-left text-[14px] font-semibold cursor-pointer hover:underline ${
                    day.ymd === today ? "text-[#2457C5]" : "text-[#1D1D1F]"
                  }`}
                >
                  {formatYmd(day.ymd, { weekday: "short", day: "numeric", month: "short" })}
                  {day.ymd === today && " (today)"}
                </button>
              )}
              {closed && <div className="text-[12px] leading-[18px] text-[#777777]">{closed}</div>}
              {entries.length > 0 ? (
                <ul className={`list-none mx-0 mb-0 p-0 flex flex-col gap-2 ${view === "week" ? "mt-2" : "mt-0"}`}>
                  {entries.map(renderEntry)}
                </ul>
              ) : (
                !closed && <p className="m-0 mt-1 text-[12px] text-[#777777]">Nothing booked</p>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  function renderMonth(days: CalendarDay[]) {
    const month = date.slice(0, 7);
    return (
      <div className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] overflow-hidden">
        <div className="grid grid-cols-7 border-b border-[#E8E8ED]" aria-hidden="true">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} className="px-1.5 sm:px-2 py-2 text-[12px] font-medium text-[#777777]">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-px bg-[#E8E8ED]">
          {days.map((day) => {
            const entries = entriesByDay.get(day.ymd) ?? [];
            const closed = closedText(day);
            return (
              <button
                key={day.ymd}
                type="button"
                onClick={() => openDay(day.ymd)}
                aria-label={`${formatYmd(day.ymd, { weekday: "long", day: "numeric", month: "long" })}, ${entries.length} on the calendar${closed ? `, ${closed}` : ""}`}
                className={`min-w-0 min-h-[64px] sm:min-h-[112px] p-1.5 sm:p-2 border-0 text-left align-top flex flex-col gap-1 cursor-pointer hover:bg-[#EDF2FC] ${
                  day.isClosed ? "bg-[#EFEFF4]" : "bg-white"
                } ${day.ymd.startsWith(month) ? "text-[#1D1D1F]" : "text-[#777777]"}`}
              >
                <span
                  className={`text-[13px] font-semibold ${
                    day.ymd === today
                      ? "inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#2457C5] text-white"
                      : ""
                  }`}
                >
                  {Number(day.ymd.slice(8))}
                </span>
                {day.holidayName && (
                  <span className="hidden sm:block max-w-full truncate text-[12px] text-[#777777]">
                    {day.holidayName}
                  </span>
                )}
                {entries.length > 0 && (
                  <span className="sm:hidden self-start rounded-[6px] bg-[#EDF2FC] px-1.5 text-[12px] font-medium text-[#2457C5]">
                    {entries.length}
                  </span>
                )}
                {entries.slice(0, 3).map((entry) => {
                  const item = entry.kind === "slot" ? entry.slot : entry.visit;
                  return (
                    <span
                      key={entry.kind === "slot" ? entry.slot.id : entry.visit.visitId}
                      className={`hidden sm:block w-full truncate border-l-[3px] pl-1.5 text-[12px] leading-[18px] ${TYPE_ACCENT[item.type]}`}
                    >
                      {formatTimeNairobi(item.startsAt)}{" "}
                      {entry.kind === "slot"
                        ? `${entry.slot.taken}/${entry.slot.capacity}`
                        : (entry.visit.family?.guardianName ?? "Booked")}
                    </span>
                  );
                })}
                {entries.length > 3 && (
                  <span className="hidden sm:block text-[12px] text-[#777777]">
                    {entries.length - 3} more
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div ref={topRef} className="flex flex-col gap-4 scroll-mt-20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[26px] leading-[34px] font-semibold m-0">Visits</h1>
          <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-0">
            Campus tours, admissions meetings and child assessments, and the places left in each.
          </p>
        </div>
        {canManageSlots && panel?.kind !== "add" && (
          <Button
            type="button"
            onClick={() => {
              setMsg(null);
              setPanel({ kind: "add" });
            }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add visiting times
          </Button>
        )}
      </div>

      {msg && (
        <div
          role={msg.type === "err" ? "alert" : "status"}
          className={`px-3.5 py-2.5 rounded-[8px] text-[13px] ${
            msg.type === "ok" ? "bg-[#E6F4EC] text-[#17613F]" : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {panel?.kind === "add" && (
        <AddSlotsPanel
          staff={staff}
          defaultDate={date > today ? date : addDays(today, 1)}
          onClose={() => setPanel(null)}
          onSaved={handleSaved}
        />
      )}
      {panel?.kind === "edit" && (
        <EditSlotPanel
          key={panel.slot.id}
          slot={panel.slot}
          staff={staff}
          onClose={() => setPanel(null)}
          onSaved={handleSaved}
        />
      )}
      {panel?.kind === "book" && (
        <BookFamilyPanel
          key={panel.slot.id}
          slot={panel.slot}
          staff={staff}
          onClose={() => setPanel(null)}
          onSaved={handleSaved}
        />
      )}

      <Card className="!p-3 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            className="!px-2.5"
            aria-label={`Previous ${view}`}
            onClick={() => move(-1)}
          >
            <ChevronLeft className="w-5 h-5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setMsg(null);
              setDate(today);
            }}
          >
            Today
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="!px-2.5"
            aria-label={`Next ${view}`}
            onClick={() => move(1)}
          >
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </Button>
        </div>
        <h2 aria-live="polite" className="m-0 text-[17px] leading-[24px] font-semibold">
          {rangeTitle(view, date)}
        </h2>
        <div className="w-full md:w-auto md:ml-auto flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Calendar view"
            className="inline-flex rounded-[10px] border border-[#D2D2DA] overflow-hidden"
          >
            {VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                aria-pressed={view === v.key}
                onClick={() => {
                  setMsg(null);
                  setView(v.key);
                }}
                className={`min-h-[44px] px-3.5 border-0 text-[14px] font-medium cursor-pointer ${
                  view === v.key ? "bg-[#2457C5] text-white" : "bg-white text-[#1D1D1F]"
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <Select
            aria-label="Filter by visit type"
            className="!w-auto min-w-0 basis-[40%] grow md:basis-auto md:grow-0 !min-h-[44px] !text-[14px]"
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="">All types</option>
            {VISIT_TYPES.map((t) => (
              <option key={t} value={t}>
                {VISIT_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Filter by host"
            className="!w-auto min-w-0 basis-[40%] grow md:basis-auto md:grow-0 !min-h-[44px] !text-[14px]"
            value={host}
            onChange={(e) => setHost(e.target.value)}
          >
            <option value="">All hosts</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
      </Card>

      {isEmpty && view !== "day" && (
        <p className="m-0 text-[13px] leading-[20px] text-[#777777]">
          {type || host
            ? "Nothing on the calendar matches these filters."
            : canManageSlots
              ? "Nothing on the calendar yet. Choose Add visiting times to set when families can come."
              : "Nothing on the calendar yet. You can still book a visit from a family record."}
        </p>
      )}

      {data === null ? (
        <Skeleton className="h-[320px] !rounded-[12px]" />
      ) : view === "month" ? (
        renderMonth(data.days)
      ) : (
        renderDays(data.days)
      )}
    </div>
  );
}
