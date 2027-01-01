"use client";

import { useEffect, useState } from "react";
import { Button, Card, Input, Select } from "@/components/ui/primitives";
import { formatWorkingHoursSummary } from "@/lib/format";
import { PIPELINE_STAGES, formatStageLabel } from "@/lib/pipeline-stages";

interface WorkingHourRow {
  dayOfWeek: number;
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
}

interface HolidayRow {
  id: string;
  holidayDate: string;
  name: string;
}

interface TaskTemplateRow {
  id: string;
  stage: string;
  taskType: string;
  titleTemplate: string;
  dueWorkingDays: number;
  isActive: boolean;
}

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export function ClocksAndTemplatesCards({
  onWorkingHoursSaved,
}: {
  onWorkingHoursSaved?: (days: WorkingHourRow[]) => void;
} = {}) {
  // Working hours
  const [days, setDays] = useState<WorkingHourRow[]>([]);
  const [whSaving, setWhSaving] = useState(false);
  const [whMsg, setWhMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Public holidays
  const [holidays, setHolidays] = useState<HolidayRow[]>([]);
  const [newHolDate, setNewHolDate] = useState("");
  const [newHolName, setNewHolName] = useState("");
  const [holSaving, setHolSaving] = useState(false);
  const [holMsg, setHolMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Stage task templates
  const [templates, setTemplates] = useState<TaskTemplateRow[]>([]);
  const [newTplStage, setNewTplStage] = useState("application_started");
  const [newTplType, setNewTplType] = useState("call");
  const [newTplTitle, setNewTplTitle] = useState("");
  const [newTplDays, setNewTplDays] = useState(2);
  const [tplSaving, setTplSaving] = useState(false);
  const [tplMsg, setTplMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    Promise.all([
      fetch("/api/settings/working-hours").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/settings/holidays").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/settings/task-templates").then((r) => (r.ok ? r.json() : null)),
    ]).then(([wh, hol, tpl]) => {
      if (wh?.days) setDays(wh.days);
      if (hol?.holidays) setHolidays(hol.holidays);
      if (tpl?.templates) setTemplates(tpl.templates);
    });
  }, []);

  async function saveWorkingHours(e: React.FormEvent) {
    e.preventDefault();
    setWhSaving(true);
    setWhMsg(null);
    try {
      const res = await fetch("/api/settings/working-hours", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      });
      const json = await res.json();
      if (!res.ok) {
        setWhMsg({ type: "err", text: json.error ?? "Could not save working hours." });
        return;
      }
      const updated = json.days ?? days;
      setDays(updated);
      onWorkingHoursSaved?.(updated);
      setWhMsg({
        type: "ok",
        text: "Working hours saved and all open response clocks recalculated.",
      });
    } finally {
      setWhSaving(false);
    }
  }

  async function addHoliday(e: React.FormEvent) {
    e.preventDefault();
    setHolSaving(true);
    setHolMsg(null);
    try {
      const res = await fetch("/api/settings/holidays", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ holidayDate: newHolDate, name: newHolName }),
      });
      const json = await res.json();
      if (!res.ok) {
        setHolMsg({ type: "err", text: json.error ?? "Could not add holiday." });
        return;
      }
      setNewHolDate("");
      setNewHolName("");
      const refreshed = await fetch("/api/settings/holidays").then((r) => r.json());
      setHolidays(refreshed.holidays ?? []);
      setHolMsg({ type: "ok", text: "Public holiday saved." });
    } finally {
      setHolSaving(false);
    }
  }

  async function deleteHoliday(id: string) {
    setHolMsg(null);
    const res = await fetch(`/api/settings/holidays?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setHolidays((prev) => prev.filter((h) => h.id !== id));
      setHolMsg({ type: "ok", text: "Public holiday removed." });
    }
  }

  async function addTemplate(e: React.FormEvent) {
    e.preventDefault();
    setTplSaving(true);
    setTplMsg(null);
    try {
      const res = await fetch("/api/settings/task-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: newTplStage,
          taskType: newTplType,
          titleTemplate: newTplTitle,
          dueWorkingDays: Number(newTplDays),
          isActive: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setTplMsg({ type: "err", text: json.error ?? "Could not add task template." });
        return;
      }
      setTemplates((prev) => [...prev, json.template]);
      setNewTplTitle("");
      setTplMsg({ type: "ok", text: "Stage task template added." });
    } finally {
      setTplSaving(false);
    }
  }

  async function toggleTemplate(tpl: TaskTemplateRow) {
    const res = await fetch("/api/settings/task-templates", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: tpl.id, isActive: !tpl.isActive }),
    });
    if (res.ok) {
      const json = await res.json();
      setTemplates((prev) => prev.map((t) => (t.id === tpl.id ? json.template : t)));
    }
  }

  async function deleteTemplate(id: string) {
    const res = await fetch(`/api/settings/task-templates?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      setTplMsg({ type: "ok", text: "Stage task template removed." });
    }
  }

  return (
    <div className="flex flex-col gap-5 mt-5">
      {/* Working Hours */}
      <Card>
        <h2 className="text-[17px] leading-[24px] font-semibold m-0">
          Working hours (Africa/Nairobi)
        </h2>
        <p className="text-[13px] text-[#777777] mt-0.5 mb-4">
          Response clocks pause outside these hours. Current schedule:{" "}
          <strong className="text-[#1D1D1F]">
            {days.length > 0 ? formatWorkingHoursSummary(days) : "Loading..."}
          </strong>
          .
        </p>
        {whMsg && (
          <div
            className={`mb-3 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
              whMsg.type === "ok"
                ? "bg-[#E6F4EC] text-[#17613F]"
                : "bg-[#FDECEA] text-[#C4251D]"
            }`}
          >
            {whMsg.text}
          </div>
        )}
        <form onSubmit={saveWorkingHours} className="flex flex-col gap-2.5">
          {days.map((d) => (
            <div
              key={d.dayOfWeek}
              className="flex flex-wrap items-center justify-between gap-3 py-2 border-b border-[#E8E8ED] last:border-0"
            >
              <label className="inline-flex items-center gap-2.5 min-w-[130px] text-[14px] font-medium text-[#1D1D1F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={d.isOpen}
                  onChange={(e) =>
                    setDays((prev) =>
                      prev.map((row) =>
                        row.dayOfWeek === d.dayOfWeek
                          ? {
                              ...row,
                              isOpen: e.target.checked,
                              openTime: e.target.checked ? row.openTime ?? "08:00" : null,
                              closeTime: e.target.checked ? row.closeTime ?? "17:00" : null,
                            }
                          : row
                      )
                    )
                  }
                  className="w-4 h-4 accent-[#7720E9]"
                />
                <span>{DAY_NAMES[d.dayOfWeek]}</span>
              </label>

              {d.isOpen ? (
                <div className="flex items-center gap-2">
                  <Input
                    type="time"
                    aria-label={`${DAY_NAMES[d.dayOfWeek]} open time`}
                    className="!w-[130px] !min-h-[40px]"
                    value={d.openTime ?? "08:00"}
                    onChange={(e) =>
                      setDays((prev) =>
                        prev.map((row) =>
                          row.dayOfWeek === d.dayOfWeek
                            ? { ...row, openTime: e.target.value }
                            : row
                        )
                      )
                    }
                  />
                  <span className="text-[13px] text-[#777777]">to</span>
                  <Input
                    type="time"
                    aria-label={`${DAY_NAMES[d.dayOfWeek]} close time`}
                    className="!w-[130px] !min-h-[40px]"
                    value={d.closeTime ?? "17:00"}
                    onChange={(e) =>
                      setDays((prev) =>
                        prev.map((row) =>
                          row.dayOfWeek === d.dayOfWeek
                            ? { ...row, closeTime: e.target.value }
                            : row
                        )
                      )
                    }
                  />
                </div>
              ) : (
                <span className="text-[13px] text-[#777777]">Closed (clock paused)</span>
              )}
            </div>
          ))}
          <div className="pt-2">
            <Button type="submit" disabled={whSaving}>
              {whSaving ? "Saving..." : "Save working hours"}
            </Button>
          </div>
        </form>
      </Card>

      {/* Kenyan Public Holidays */}
      <Card>
        <h2 className="text-[17px] leading-[24px] font-semibold m-0">
          Kenyan public holidays
        </h2>
        <p className="text-[13px] text-[#777777] mt-0.5 mb-4">
          Response clocks pause on these dates. Add dates that are announced late (such as Eid
          al-Fitr, Eid al-Adha, or special gazetted holidays) by hand below.
        </p>
        {holMsg && (
          <div
            className={`mb-3 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
              holMsg.type === "ok"
                ? "bg-[#E6F4EC] text-[#17613F]"
                : "bg-[#FDECEA] text-[#C4251D]"
            }`}
          >
            {holMsg.text}
          </div>
        )}
        <form onSubmit={addHoliday} className="flex flex-wrap items-end gap-3 mb-4">
          <div>
            <label
              htmlFor="hol-date"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Date
            </label>
            <Input
              id="hol-date"
              type="date"
              required
              className="!w-[165px] !min-h-[42px]"
              value={newHolDate}
              onChange={(e) => setNewHolDate(e.target.value)}
            />
          </div>
          <div className="flex-1 min-w-[200px]">
            <label
              htmlFor="hol-name"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Holiday name
            </label>
            <Input
              id="hol-name"
              type="text"
              required
              placeholder="e.g. Eid al-Fitr"
              className="!min-h-[42px]"
              value={newHolName}
              onChange={(e) => setNewHolName(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={holSaving} className="!min-h-[42px]">
            {holSaving ? "Adding..." : "Add holiday"}
          </Button>
        </form>

        <div className="max-h-[280px] overflow-y-auto divide-y divide-[#E8E8ED] border-t border-[#E8E8ED]">
          {holidays.map((h) => (
            <div
              key={h.id}
              className="flex items-center justify-between gap-3 py-2 text-[13px]"
            >
              <div>
                <strong className="font-medium text-[#1D1D1F]">{h.holidayDate}</strong>{" "}
                <span className="text-[#777777]">· {h.name}</span>
              </div>
              <button
                type="button"
                onClick={() => void deleteHoliday(h.id)}
                className="text-[12px] text-[#C4251D] underline bg-transparent border-0 cursor-pointer"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </Card>

      {/* Stage Task Templates */}
      <Card>
        <h2 className="text-[17px] leading-[24px] font-semibold m-0">
          Stage task templates
        </h2>
        <p className="text-[13px] text-[#777777] mt-0.5 mb-4">
          Automatically create a follow-up task when an application enters a stage. Use{" "}
          <code>{"{{child}}"}</code> for the child&rsquo;s name.
        </p>
        {tplMsg && (
          <div
            className={`mb-3 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
              tplMsg.type === "ok"
                ? "bg-[#E6F4EC] text-[#17613F]"
                : "bg-[#FDECEA] text-[#C4251D]"
            }`}
          >
            {tplMsg.text}
          </div>
        )}

        <div className="flex flex-col divide-y divide-[#E8E8ED] mb-4">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]"
            >
              <div>
                <div className="font-medium text-[#1D1D1F]">
                  {formatStageLabel(tpl.stage)} · {tpl.titleTemplate}
                </div>
                <div className="text-[12px] text-[#777777]">
                  Type: {tpl.taskType} · Due in {tpl.dueWorkingDays} working{" "}
                  {tpl.dueWorkingDays === 1 ? "day" : "days"} ·{" "}
                  {tpl.isActive ? "Active" : "Paused"}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void toggleTemplate(tpl)}
                  className="text-[12px] font-medium text-[#7720E9] underline bg-transparent border-0 cursor-pointer"
                >
                  {tpl.isActive ? "Pause" : "Enable"}
                </button>
                <button
                  type="button"
                  onClick={() => void deleteTemplate(tpl.id)}
                  className="text-[12px] text-[#C4251D] underline bg-transparent border-0 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={addTemplate} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3">
            <label
              htmlFor="tpl-stage"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Stage
            </label>
            <Select
              id="tpl-stage"
              value={newTplStage}
              onChange={(e) => setNewTplStage(e.target.value)}
              className="!min-h-[42px]"
            >
              {PIPELINE_STAGES.filter((s) => s.key !== "enrolled").map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="tpl-type"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Type
            </label>
            <Select
              id="tpl-type"
              value={newTplType}
              onChange={(e) => setNewTplType(e.target.value)}
              className="!min-h-[42px]"
            >
              <option value="call">Call</option>
              <option value="email">Email</option>
              <option value="meeting">Meeting</option>
              <option value="other">Other</option>
            </Select>
          </div>
          <div className="sm:col-span-4">
            <label
              htmlFor="tpl-title"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Task title
            </label>
            <Input
              id="tpl-title"
              required
              placeholder="Follow up with {{child}}'s parent"
              value={newTplTitle}
              onChange={(e) => setNewTplTitle(e.target.value)}
              className="!min-h-[42px]"
            />
          </div>
          <div className="sm:col-span-1">
            <label
              htmlFor="tpl-days"
              className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
            >
              Days
            </label>
            <Input
              id="tpl-days"
              type="number"
              min={1}
              max={30}
              required
              value={newTplDays}
              onChange={(e) => setNewTplDays(Number(e.target.value))}
              className="!min-h-[42px]"
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={tplSaving} className="w-full !min-h-[42px]">
              {tplSaving ? "Adding..." : "Add"}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
