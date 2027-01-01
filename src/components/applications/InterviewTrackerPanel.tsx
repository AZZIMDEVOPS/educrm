"use client";

import React, { useMemo, useState } from "react";
import { CalendarPlus, Download, Plus, Users } from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  Input,
  NotificationBanner,
  Select,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import type {
  InterviewGradeRow,
  InterviewTrackerData,
} from "@/server/services/interview-tracker-service";

export function InterviewTrackerPanel({
  initialData,
  editable = false,
}: {
  initialData: InterviewTrackerData;
  editable?: boolean;
}) {
  const [data, setData] = useState<InterviewTrackerData>(initialData);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Quick-record interview form (editable mode)
  const [quickRowId, setQuickRowId] = useState(initialData.rows[0]?.id ?? "");
  const [quickPeriodId, setQuickPeriodId] = useState(
    initialData.periods[initialData.periods.length - 1]?.id ?? ""
  );
  const [quickCount, setQuickCount] = useState("1");

  // Add period form (editable mode)
  const [newPeriodLabel, setNewPeriodLabel] = useState("");
  const [showAddPeriod, setShowAddPeriod] = useState(false);

  // Draft values for inline cell editing
  const [draftCells, setDraftCells] = useState<Record<string, string>>({});

  const groupedSections = useMemo(() => {
    const groups: Array<{ name: string; rows: InterviewGradeRow[] }> = [];
    for (const r of data.rows) {
      let grp = groups.find((g) => g.name === r.section);
      if (!grp) {
        grp = { name: r.section, rows: [] };
        groups.push(grp);
      }
      grp.rows.push(r);
    }
    return groups;
  }, [data.rows]);

  const periodTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const p of data.periods) {
      totals[p.id] = data.rows.reduce((sum, r) => sum + (r.counts[p.id] ?? 0), 0);
    }
    return totals;
  }, [data.periods, data.rows]);

  const grandTotal = useMemo(
    () => Object.values(periodTotals).reduce((a, b) => a + b, 0),
    [periodTotals]
  );

  async function postUpdate(payload: Record<string, unknown>, successMsg?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/interview-tracker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not update the interview tracker.");
        return false;
      }
      setData(json.data);
      if (successMsg) setNotice(successMsg);
      return true;
    } catch {
      setError("Network error while saving interview tracker.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickRecord(e: React.FormEvent) {
    e.preventDefault();
    const delta = Math.max(1, Math.floor(Number(quickCount) || 1));
    const ok = await postUpdate(
      { action: "increment", rowId: quickRowId, periodId: quickPeriodId, delta },
      `Recorded ${delta} completed admissions interview${delta === 1 ? "" : "s"}.`
    );
    if (ok) setQuickCount("1");
  }

  async function handleAddPeriod(e: React.FormEvent) {
    e.preventDefault();
    const label = newPeriodLabel.trim();
    if (!label) return;
    const ok = await postUpdate(
      { action: "add_period", label },
      `Added interview period "${label.toUpperCase()}".`
    );
    if (ok) {
      setNewPeriodLabel("");
      setShowAddPeriod(false);
    }
  }

  async function commitCell(rowId: string, periodId: string, rawVal: string) {
    const key = `${rowId}:${periodId}`;
    const num = Math.max(0, Math.min(9999, Math.floor(Number(rawVal) || 0)));
    setDraftCells((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const currentRow = data.rows.find((r) => r.id === rowId);
    if ((currentRow?.counts[periodId] ?? 0) === num) return;
    await postUpdate({ action: "set_cell", rowId, periodId, value: num });
  }

  return (
    <Card className="flex flex-col gap-5">
      <CardHeader
        title={data.title}
        subtitle={
          editable
            ? "Record and update learners who visited the admissions office and completed their admissions interview. Updates reflect immediately on COO, Admin, Super Admin and Communications reports."
            : `Live admissions interview report entered by the Admissions Liaison Officer.${data.updatedByName ? ` Last updated by ${data.updatedByName} (${formatDateTimeNairobi(data.updatedAt)}).` : ""}`
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {editable && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowAddPeriod((v) => !v)}
              >
                <CalendarPlus className="w-4 h-4" aria-hidden="true" />
                Add period
              </Button>
            )}
            <a
              href="/api/interview-tracker/export"
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white transition-colors"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              Export Excel (.xlsx)
            </a>
          </div>
        }
      />

      {/* Top Section Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {groupedSections.map((sec) => {
          const secTotal = sec.rows.reduce(
            (sum, r) => sum + data.periods.reduce((acc, p) => acc + (r.counts[p.id] ?? 0), 0),
            0
          );
          return (
            <div
              key={sec.name}
              className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] px-3.5 py-2.5"
            >
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[var(--mec-muted)] truncate">
                {sec.name}
              </div>
              <div className="mt-0.5 text-[20px] font-semibold tabular-nums text-[var(--mec-ink)]">
                {secTotal}
              </div>
            </div>
          );
        })}
        <div className="rounded-[12px] border border-[var(--mec-purple-border)] bg-[var(--mec-purple-tint)] px-3.5 py-2.5">
          <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.04em] text-[#7720E9]">
            <Users className="w-3.5 h-3.5" aria-hidden="true" />
            Grand Total
          </div>
          <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[#7720E9]">
            {grandTotal}
          </div>
        </div>
      </div>

      {error && (
        <NotificationBanner tone="error" onDismiss={() => setError(null)}>
          {error}
        </NotificationBanner>
      )}
      {notice && (
        <NotificationBanner tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </NotificationBanner>
      )}

      {/* Admissions Liaison Officer Input Controls */}
      {editable && (
        <div className="flex flex-col gap-3">
          <form
            onSubmit={handleQuickRecord}
            className="grid grid-cols-1 sm:grid-cols-4 gap-3 rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-3.5 items-end"
          >
            <div>
              <label
                htmlFor="it-grade"
                className="block text-[11.5px] font-medium text-[var(--mec-muted)] mb-1"
              >
                Grade interviewed
              </label>
              <Select
                id="it-grade"
                value={quickRowId}
                onChange={(e) => setQuickRowId(e.target.value)}
                className="!min-h-[38px] text-[13px]"
              >
                {data.rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.section} — {r.grade}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label
                htmlFor="it-period"
                className="block text-[11.5px] font-medium text-[var(--mec-muted)] mb-1"
              >
                Interview date period
              </label>
              <Select
                id="it-period"
                value={quickPeriodId}
                onChange={(e) => setQuickPeriodId(e.target.value)}
                className="!min-h-[38px] text-[13px]"
              >
                {data.periods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label
                htmlFor="it-count"
                className="block text-[11.5px] font-medium text-[var(--mec-muted)] mb-1"
              >
                Learners interviewed (+)
              </label>
              <Input
                id="it-count"
                type="number"
                min={1}
                max={200}
                value={quickCount}
                onChange={(e) => setQuickCount(e.target.value)}
                className="!min-h-[38px] text-[13px]"
              />
            </div>
            <Button type="submit" size="sm" loading={busy} className="w-full !min-h-[38px]">
              <Plus className="w-4 h-4" aria-hidden="true" />
              Record interview
            </Button>
          </form>

          {showAddPeriod && (
            <form
              onSubmit={handleAddPeriod}
              className="flex flex-wrap items-center gap-2.5 rounded-[12px] border border-[var(--mec-blue-border)] bg-[var(--mec-blue-tint)] p-3.5"
            >
              <Input
                value={newPeriodLabel}
                onChange={(e) => setNewPeriodLabel(e.target.value)}
                placeholder="New period label, e.g. 1ST - 15TH JAN"
                required
                className="flex-1 min-w-[220px] !min-h-[38px] text-[13px]"
              />
              <Button type="submit" size="sm" loading={busy}>
                Save period
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setShowAddPeriod(false)}
              >
                Cancel
              </Button>
            </form>
          )}
        </div>
      )}

      {/* Official Interview Tracker Matrix */}
      <div className="w-full overflow-x-auto rounded-[12px] border border-[var(--mec-line)]">
        <table className="w-full border-collapse text-[12.5px] leading-[18px]">
          <thead>
            <tr className="bg-[#7720E9] text-white">
              <th
                scope="col"
                className="text-left font-semibold px-3.5 py-3 border-r border-white/15 whitespace-nowrap"
              >
                SECTION
              </th>
              <th
                scope="col"
                className="text-left font-semibold px-3.5 py-3 border-r border-white/15 whitespace-nowrap"
              >
                GRADE
              </th>
              {data.periods.map((p) => (
                <th
                  key={p.id}
                  scope="col"
                  className="text-center font-semibold px-3 py-3 border-r border-white/15 whitespace-nowrap"
                >
                  {p.label}
                </th>
              ))}
              <th
                scope="col"
                className="text-center font-semibold px-3 py-3 border-r border-white/15 whitespace-nowrap"
              >
                GRADE TOTAL
              </th>
              <th
                scope="col"
                className="text-center font-semibold px-3.5 py-3 whitespace-nowrap"
              >
                SECTION TOTAL
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--mec-line)]">
            {groupedSections.map((sec) => {
              const secTotal = sec.rows.reduce(
                (sum, r) =>
                  sum + data.periods.reduce((acc, p) => acc + (r.counts[p.id] ?? 0), 0),
                0
              );
              return sec.rows.map((r, rowIdx) => {
                const gradeTotal = data.periods.reduce(
                  (acc, p) => acc + (r.counts[p.id] ?? 0),
                  0
                );
                const isAlt = rowIdx % 2 === 1;
                return (
                  <tr
                    key={r.id}
                    className={
                      isAlt ? "bg-[var(--mec-surface-subtle)]" : "bg-[var(--mec-surface)]"
                    }
                  >
                    {rowIdx === 0 && (
                      <th
                        scope="rowgroup"
                        rowSpan={sec.rows.length}
                        className="text-left font-semibold px-3.5 py-2.5 text-[var(--mec-ink)] bg-[var(--mec-surface)] border-r border-[var(--mec-line)] align-middle whitespace-nowrap"
                      >
                        {sec.name}
                      </th>
                    )}

                    <th
                      scope="row"
                      className="text-left font-medium px-3.5 py-2.5 text-[var(--mec-ink)] border-r border-[var(--mec-line)] whitespace-nowrap"
                    >
                      {r.grade}
                    </th>

                    {data.periods.map((p) => {
                      const val = r.counts[p.id] ?? 0;
                      const key = `${r.id}:${p.id}`;
                      const draft = draftCells[key];
                      return (
                        <td
                          key={p.id}
                          className="text-center px-2 py-2 border-r border-[var(--mec-line)] tabular-nums text-[var(--mec-ink)]"
                        >
                          {editable ? (
                            <input
                              type="number"
                              min={0}
                              max={9999}
                              aria-label={`${r.grade} ${p.label}`}
                              value={draft !== undefined ? draft : String(val)}
                              onChange={(e) =>
                                setDraftCells((prev) => ({ ...prev, [key]: e.target.value }))
                              }
                              onBlur={(e) => void commitCell(r.id, p.id, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  (e.currentTarget as HTMLInputElement).blur();
                                }
                              }}
                              className="w-[62px] h-[30px] text-center rounded-[7px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium tabular-nums text-[var(--mec-ink)] focus:border-[#7720E9]"
                            />
                          ) : val > 0 ? (
                            <span className="font-medium">{val}</span>
                          ) : (
                            <span className="text-[var(--mec-muted)]">–</span>
                          )}
                        </td>
                      );
                    })}

                    <td className="text-center px-3 py-2.5 font-semibold tabular-nums bg-[var(--mec-blue-tint)] text-[#2457C5] border-r border-[var(--mec-line)]">
                      {gradeTotal}
                    </td>

                    {rowIdx === 0 && (
                      <td
                        rowSpan={sec.rows.length}
                        className="text-center px-3.5 py-2.5 font-bold text-[14px] tabular-nums bg-[var(--mec-purple-tint)] text-[#7720E9] align-middle"
                      >
                        {secTotal}
                      </td>
                    )}
                  </tr>
                );
              });
            })}
          </tbody>

          <tfoot>
            <tr className="bg-[#7720E9] text-white font-bold">
              <td colSpan={2} className="px-3.5 py-3 border-r border-white/15">
                GRAND TOTAL
              </td>
              {data.periods.map((p) => (
                <td
                  key={p.id}
                  className="text-center px-3 py-3 border-r border-white/15 tabular-nums"
                >
                  {periodTotals[p.id] ?? 0}
                </td>
              ))}
              <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                {grandTotal}
              </td>
              <td className="text-center px-3.5 py-3 tabular-nums">{grandTotal}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}
