"use client";

import React, { useMemo, useState } from "react";
import {
  Calendar,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  FieldLabel,
  Input,
  MetricCard,
  NotificationBanner,
  PageHeader,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { InterviewTrackerPanel } from "@/components/applications/InterviewTrackerPanel";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  INTERVIEW_GRADE_CATALOG,
  INTERVIEW_OUTCOMES,
  INTERVIEW_SECTIONS,
  type InterviewOutcome,
  type InterviewRollupBucket,
  type InterviewsSheetData,
} from "@/lib/interviews-constants";
import type { InterviewTrackerData } from "@/server/services/interview-tracker-service";

type SheetTab = "daily_log" | "daily" | "weekly" | "monthly" | "termly" | "matrix";

function todayYmd(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function outcomeTone(outcome: InterviewOutcome) {
  if (outcome === "Recommended" || outcome === "Completed") return "done" as const;
  if (outcome === "Follow-up Needed") return "overdue" as const;
  return "due_soon" as const;
}

function RollupTable({
  title,
  subtitle,
  periodHeader,
  buckets,
}: {
  title: string;
  subtitle: string;
  periodHeader: string;
  buckets: InterviewRollupBucket[];
}) {
  const sectionTotals = useMemo(
    () =>
      Object.fromEntries(
        INTERVIEW_SECTIONS.map((s) => [
          s,
          buckets.reduce((sum, b) => sum + (b.bySection[s] ?? 0), 0),
        ])
      ),
    [buckets]
  );
  const grandTotal = useMemo(() => buckets.reduce((sum, b) => sum + b.total, 0), [buckets]);

  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} />
      {buckets.length === 0 ? (
        <EmptyState
          icon={<FileSpreadsheet className="w-5 h-5" />}
          title="No accumulated interviews yet"
          description="As the Admissions Liaison Officer enters daily interviewed learners, daily, weekly, monthly and termly totals roll up here automatically."
          className="border-0 bg-transparent py-8"
        />
      ) : (
        <div className="overflow-x-auto rounded-[12px] border border-[var(--mec-line)]">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="bg-[#7720E9] text-white">
                <th className="text-left font-semibold px-3.5 py-3 border-r border-white/15 whitespace-nowrap">
                  {periodHeader}
                </th>
                {INTERVIEW_SECTIONS.map((sec) => (
                  <th
                    key={sec}
                    className="text-center font-semibold px-2.5 py-3 border-r border-white/15 whitespace-nowrap text-[11px]"
                  >
                    {sec}
                  </th>
                ))}
                <th className="text-center font-semibold px-3.5 py-3 whitespace-nowrap">
                  TOTAL
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--mec-line)]">
              {buckets.map((b, idx) => (
                <tr
                  key={b.key}
                  className={idx % 2 === 1 ? "bg-[var(--mec-surface-subtle)]" : "bg-[var(--mec-surface)]"}
                >
                  <td className="px-3.5 py-2.5 border-r border-[var(--mec-line)] whitespace-nowrap">
                    <div className="font-semibold text-[var(--mec-ink)]">{b.label}</div>
                    {b.sublabel && (
                      <div className="text-[11px] text-[var(--mec-muted)]">{b.sublabel}</div>
                    )}
                  </td>
                  {INTERVIEW_SECTIONS.map((sec) => {
                    const n = b.bySection[sec] ?? 0;
                    return (
                      <td
                        key={sec}
                        className="text-center px-2.5 py-2.5 border-r border-[var(--mec-line)] tabular-nums"
                      >
                        {n > 0 ? (
                          <span className="font-medium text-[var(--mec-ink)]">{n}</span>
                        ) : (
                          <span className="text-[var(--mec-muted)]">–</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="text-center px-3.5 py-2.5 font-bold tabular-nums bg-[var(--mec-blue-tint)] text-[#2457C5]">
                    {b.total}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-[#7720E9] text-white font-bold">
                <td className="px-3.5 py-3 border-r border-white/15">GRAND TOTAL</td>
                {INTERVIEW_SECTIONS.map((sec) => (
                  <td
                    key={sec}
                    className="text-center px-2.5 py-3 border-r border-white/15 tabular-nums"
                  >
                    {sectionTotals[sec] ?? 0}
                  </td>
                ))}
                <td className="text-center px-3.5 py-3 tabular-nums">{grandTotal}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  );
}

export function InterviewsSheetClient({
  initialSheet,
  initialTracker,
  canEdit,
}: {
  initialSheet: InterviewsSheetData;
  initialTracker: InterviewTrackerData;
  canEdit: boolean;
}) {
  const [sheet, setSheet] = useState<InterviewsSheetData>(initialSheet);
  const [tab, setTab] = useState<SheetTab>(canEdit ? "daily_log" : "daily");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters for Daily Log
  const [q, setQ] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [sectionFilter, setSectionFilter] = useState("all");
  const [termFilter, setTermFilter] = useState("all");

  // Excel-style quick add form (Admissions Liaison Officer ONLY)
  const [interviewDate, setInterviewDate] = useState(() => todayYmd());
  const [learnerName, setLearnerName] = useState("");
  const [parentName, setParentName] = useState("");
  const [parentPhone, setParentPhone] = useState("");
  const [grade, setGrade] = useState(INTERVIEW_GRADE_CATALOG[3].grade); // GRADE 1 default
  const [outcome, setOutcome] = useState<InterviewOutcome>("Completed");
  const [remarks, setRemarks] = useState("");

  async function handleAddRow(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const cat = INTERVIEW_GRADE_CATALOG.find((g) => g.grade === grade);
      const res = await fetch("/api/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interviewDate,
          learnerName,
          parentName,
          parentPhone: parentPhone.trim() || null,
          grade,
          section: cat?.section,
          outcome,
          remarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not record learner interview.");
        return;
      }
      setSheet(json.data);
      setLearnerName("");
      setParentName("");
      setParentPhone("");
      setRemarks("");
      setNotice(`Recorded interview for ${learnerName}. Daily, weekly, monthly & termly totals updated.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleOutcomeChange(id: string, nextOutcome: InterviewOutcome) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/interviews", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, outcome: nextOutcome }),
      });
      const json = await res.json();
      if (res.ok && json.data) setSheet(json.data);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string, name: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/interviews?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not remove row.");
        return;
      }
      setSheet(json.data);
      setNotice(`Removed interview entry for ${name}.`);
    } finally {
      setBusy(false);
    }
  }

  const availableTerms = useMemo(
    () => [...new Set(sheet.entries.map((e) => e.termLabel))].sort().reverse(),
    [sheet.entries]
  );

  const filteredEntries = useMemo(() => {
    const query = q.trim().toLowerCase();
    return sheet.entries.filter((e) => {
      if (dateFilter && e.interviewDate !== dateFilter) return false;
      if (sectionFilter !== "all" && e.section !== sectionFilter) return false;
      if (termFilter !== "all" && e.termLabel !== termFilter) return false;
      if (query) {
        const hay = [
          e.interviewDate,
          e.learnerName,
          e.parentName,
          e.parentPhone ?? "",
          e.section,
          e.grade,
          e.termLabel,
          e.outcome,
          e.remarks,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [sheet.entries, q, dateFilter, sectionFilter, termFilter]);

  return (
    <div className="flex flex-col gap-6 max-w-[1320px] mx-auto">
      <PageHeader
        eyebrow={`Admissions · ${sheet.summary.currentCbcTerm} & ${sheet.summary.currentCambridgeTerm}`}
        title="Admissions Interviews"
        subtitle={
          canEdit
            ? "Fill in interviewed learners per day in this live Excel-style register. Totals automatically accumulate per day, per week, per month and per term for COO, Admin, Super Admin and Communications."
            : `Live admissions interviews report updated by the Admissions Liaison Officer.${sheet.lastUpdatedAt ? ` Latest update: ${formatDateTimeNairobi(sheet.lastUpdatedAt)} by ${sheet.lastUpdatedByName ?? "ADMISSIONS LIAISON OFFICER"}.` : ""}`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!canEdit && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--mec-purple-tint)] px-3 py-1.5 text-[12px] font-medium text-[#7720E9]">
                <Lock className="w-3.5 h-3.5" />
                Live Report View
              </span>
            )}
            <a
              href="/api/interviews/export"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white transition-colors"
            >
              <Download className="w-4 h-4" />
              Export Excel (.xlsx)
            </a>
          </div>
        }
      />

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

      {/* 4 Live Roll-up Summary KPIs: Day -> Week -> Month -> Term */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Today"
          value={String(sheet.summary.todayCount)}
          caption="Learners interviewed today"
          icon={<Calendar className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="This Week"
          value={String(sheet.summary.thisWeekCount)}
          caption="Weekly accumulation (Mon – Sun)"
          icon={<CalendarDays className="w-4 h-4" />}
          accent="blue"
        />
        <MetricCard
          label="This Month"
          value={String(sheet.summary.thisMonthCount)}
          caption="Monthly accumulation"
          icon={<CalendarRange className="w-4 h-4" />}
          accent="purple"
        />
        <MetricCard
          label="This Term"
          value={String(sheet.summary.thisTermCount)}
          caption={`${sheet.summary.currentCbcTerm} & Cambridge Term 2`}
          icon={<ClipboardCheck className="w-4 h-4" />}
          accent="green"
        />
      </div>

      {/* Spreadsheet Quick Entry Row (Admissions Liaison Officer ONLY) */}
      {canEdit && (
        <Card>
          <CardHeader
            title="Daily Interview Sheet — Add Learner Interviewed"
            subtitle="Enter each learner interviewed on the day; weekly, monthly and termly reports accumulate automatically."
          />
          <form
            onSubmit={handleAddRow}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"
          >
            <div>
              <FieldLabel htmlFor="iv-date" required>
                Interview Date
              </FieldLabel>
              <Input
                id="iv-date"
                type="date"
                required
                value={interviewDate}
                onChange={(e) => setInterviewDate(e.target.value)}
              />
            </div>

            <div>
              <FieldLabel htmlFor="iv-learner" required>
                Learner Full Name
              </FieldLabel>
              <Input
                id="iv-learner"
                required
                value={learnerName}
                onChange={(e) => setLearnerName(e.target.value)}
                placeholder="e.g. Zuri Barasa"
              />
            </div>

            <div>
              <FieldLabel htmlFor="iv-grade" required>
                Grade &amp; Section
              </FieldLabel>
              <Select
                id="iv-grade"
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
              >
                {INTERVIEW_GRADE_CATALOG.map((g) => (
                  <option key={g.grade} value={g.grade}>
                    {g.section} — {g.grade}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="iv-outcome">Outcome / Status</FieldLabel>
              <Select
                id="iv-outcome"
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as InterviewOutcome)}
              >
                {INTERVIEW_OUTCOMES.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="iv-parent">Parent / Guardian Name</FieldLabel>
              <Input
                id="iv-parent"
                value={parentName}
                onChange={(e) => setParentName(e.target.value)}
                placeholder="e.g. Lydia Barasa"
              />
            </div>

            <div>
              <FieldLabel htmlFor="iv-phone">Parent Phone</FieldLabel>
              <Input
                id="iv-phone"
                value={parentPhone}
                onChange={(e) => setParentPhone(e.target.value)}
                placeholder="0700 000 318"
              />
            </div>

            <div>
              <FieldLabel htmlFor="iv-rem">Remarks (optional)</FieldLabel>
              <Input
                id="iv-rem"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Assessment score / interview note"
              />
            </div>

            <div className="flex items-end">
              <Button type="submit" loading={busy} className="w-full !min-h-[42px]">
                <Plus className="w-4 h-4" />
                Add Learner Row
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Accumulation View Switcher */}
      <div
        role="tablist"
        aria-label="Interview views"
        className="inline-flex flex-wrap gap-1.5 self-start rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
      >
        {(
          [
            { id: "daily_log", label: `Daily Learner Sheet (${sheet.entries.length})` },
            { id: "daily", label: `Per Day (${sheet.daily.length})` },
            { id: "weekly", label: `Per Week (${sheet.weekly.length})` },
            { id: "monthly", label: `Per Month (${sheet.monthly.length})` },
            { id: "termly", label: `Per Term (${sheet.termly.length})` },
            { id: "matrix", label: "Intake Period Matrix" },
          ] as Array<{ id: SheetTab; label: string }>
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={`min-h-[36px] rounded-[10px] px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-all ${
                active
                  ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                  : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Full Excel-Style Daily Learner Sheet */}
      {tab === "daily_log" && (
        <Card className="flex flex-col gap-4">
          <CardHeader
            title={`Daily Interviewed Learners (${filteredEntries.length})`}
            subtitle="Every learner recorded by the Admissions Liaison Officer with date, grade, term and outcome."
          />

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search
                className="w-4 h-4 text-[var(--mec-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search learner, parent, phone, grade or remarks..."
                className="w-full min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px]"
              />
            </div>

            <input
              type="date"
              aria-label="Filter by date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px]"
            />

            <select
              aria-label="Filter by section"
              value={sectionFilter}
              onChange={(e) => setSectionFilter(e.target.value)}
              className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px]"
            >
              <option value="all">All sections</option>
              {INTERVIEW_SECTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by term"
              value={termFilter}
              onChange={(e) => setTermFilter(e.target.value)}
              className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px]"
            >
              <option value="all">All terms</option>
              {availableTerms.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {filteredEntries.length === 0 ? (
            <EmptyState
              icon={<ClipboardCheck className="w-5 h-5" />}
              title="No learner interviews recorded yet"
              description={
                canEdit
                  ? "Use the quick-entry bar above to add learners interviewed today."
                  : "Learners entered by the Admissions Liaison Officer will appear here live."
              }
              className="border-0 bg-transparent py-8"
            />
          ) : (
            <div className="overflow-x-auto rounded-[12px] border border-[var(--mec-line)]">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr className="bg-[#7720E9] text-white">
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">DATE</th>
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">LEARNER NAME</th>
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">PARENT &amp; PHONE</th>
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">SECTION &amp; GRADE</th>
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">TERM</th>
                    <th className="text-left font-semibold px-3 py-2.5 border-r border-white/15">OUTCOME</th>
                    <th className="text-left font-semibold px-3 py-2.5">REMARKS</th>
                    {canEdit && <th className="text-right font-semibold px-3 py-2.5">DEL</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--mec-line)]">
                  {filteredEntries.map((row, i) => (
                    <tr
                      key={row.id}
                      className={i % 2 === 1 ? "bg-[var(--mec-surface-subtle)]" : "bg-[var(--mec-surface)]"}
                    >
                      <td className="px-3 py-2.5 whitespace-nowrap font-semibold text-[#7720E9] border-r border-[var(--mec-line)]">
                        {row.interviewDate}
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-[var(--mec-ink)] border-r border-[var(--mec-line)]">
                        {row.learnerName}
                      </td>
                      <td className="px-3 py-2.5 border-r border-[var(--mec-line)]">
                        <div className="text-[var(--mec-ink)]">{row.parentName || "—"}</div>
                        {row.parentPhone && (
                          <div className="text-[11px] text-[var(--mec-muted)]">{row.parentPhone}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 border-r border-[var(--mec-line)] whitespace-nowrap">
                        <div className="font-medium text-[var(--mec-ink)]">{row.grade}</div>
                        <div className="text-[11px] text-[var(--mec-muted)]">{row.section}</div>
                      </td>
                      <td className="px-3 py-2.5 border-r border-[var(--mec-line)] whitespace-nowrap text-[11.5px] font-medium text-[#2457C5]">
                        {row.termLabel}
                      </td>
                      <td className="px-3 py-2.5 border-r border-[var(--mec-line)] whitespace-nowrap">
                        {canEdit ? (
                          <select
                            aria-label={`Outcome for ${row.learnerName}`}
                            value={row.outcome}
                            disabled={busy}
                            onChange={(e) =>
                              void handleOutcomeChange(row.id, e.target.value as InterviewOutcome)
                            }
                            className="h-[30px] rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-2 text-[12px]"
                          >
                            {INTERVIEW_OUTCOMES.map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <StatusPill tone={outcomeTone(row.outcome)} label={row.outcome} />
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--mec-muted)] max-w-[220px]">
                        {row.remarks || "—"}
                      </td>
                      {canEdit && (
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Delete ${row.learnerName}`}
                            onClick={() => void handleDelete(row.id, row.learnerName)}
                            className="inline-flex items-center justify-center w-7 h-7 rounded-[7px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-[var(--mec-muted)] hover:text-[#C4251D] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* TAB 2: Per Day Summary */}
      {tab === "daily" && (
        <RollupTable
          title="Interviews Per Day"
          subtitle="Daily totals automatically calculated from the Admissions Liaison Officer's daily learner entries."
          periodHeader="INTERVIEW DATE"
          buckets={sheet.daily}
        />
      )}

      {/* TAB 3: Per Week Accumulation */}
      {tab === "weekly" && (
        <RollupTable
          title="Weekly Interviews Accumulation"
          subtitle="Every daily interview automatically accumulated into Monday–Sunday weekly totals by school section."
          periodHeader="WEEK"
          buckets={sheet.weekly}
        />
      )}

      {/* TAB 4: Per Month Accumulation */}
      {tab === "monthly" && (
        <RollupTable
          title="Monthly Interviews Accumulation"
          subtitle="Every weekly and daily interview automatically accumulated into monthly totals by school section."
          periodHeader="MONTH"
          buckets={sheet.monthly}
        />
      )}

      {/* TAB 5: Per Term Accumulation */}
      {tab === "termly" && (
        <RollupTable
          title="Termly Interviews Accumulation"
          subtitle="Automatically accumulated per term across CBC 2027 and Cambridge Academic Year 2026–2027."
          periodHeader="ACADEMIC TERM"
          buckets={sheet.termly}
        />
      )}

      {/* TAB 6: Existing 2027 Intake Period Matrix */}
      {tab === "matrix" && (
        <InterviewTrackerPanel initialData={initialTracker} editable={canEdit} />
      )}
    </div>
  );
}
