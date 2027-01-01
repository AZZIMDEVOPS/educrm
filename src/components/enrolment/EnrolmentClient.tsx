"use client";

import React, { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Calendar,
  CalendarClock,
  CheckCircle2,
  Download,
  GraduationCap,
  Search,
  Users,
} from "lucide-react";
import {
  Card,
  CardHeader,
  EmptyState,
  LoadingSpinner,
  MetricCard,
  PageHeader,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateNairobi } from "@/lib/format";
import type { OverallEnrolmentData } from "@/server/services/enrolment-service";

type EnrolmentTab = "sections" | "intakes" | "learners";

export function EnrolmentClient({
  initialData,
}: {
  initialData: OverallEnrolmentData;
}) {
  const router = useRouter();
  const [data, setData] = useState<OverallEnrolmentData>(initialData);
  const [year, setYear] = useState(initialData.selectedYear);
  const [intake, setIntake] = useState(initialData.selectedIntakeFilter);
  const [section, setSection] = useState(initialData.selectedSectionSlug);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<EnrolmentTab>("sections");
  const [search, setSearch] = useState("");

  const load = useCallback(
    async (nextYear: string, nextIntake: string, nextSection: string) => {
      setLoading(true);
      try {
        const sp = new URLSearchParams();
        if (nextYear && nextYear !== "all") sp.set("year", nextYear);
        if (nextIntake && nextIntake !== "all") sp.set("intake", nextIntake);
        if (nextSection && nextSection !== "all") sp.set("section", nextSection);
        const qs = sp.toString();
        router.replace(qs ? `/enrolment?${qs}` : "/enrolment", { scroll: false });

        const res = await fetch(`/api/enrolment${qs ? `?${qs}` : ""}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const json: OverallEnrolmentData = await res.json();
          setData(json);
        }
      } finally {
        setLoading(false);
      }
    },
    [router]
  );

  const exportQs = useMemo(() => {
    const sp = new URLSearchParams();
    if (year !== "all") sp.set("year", year);
    if (intake !== "all") sp.set("intake", intake);
    if (section !== "all") sp.set("section", section);
    const s = sp.toString();
    return s ? `?${s}` : "";
  }, [year, intake, section]);

  const filteredLearners = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data.learners;
    return data.learners.filter(
      (l) =>
        l.childName.toLowerCase().includes(q) ||
        l.guardianName.toLowerCase().includes(q) ||
        l.reference.toLowerCase().includes(q) ||
        (l.admissionNumber ?? "").toLowerCase().includes(q) ||
        l.gradeName.toLowerCase().includes(q)
    );
  }, [data.learners, search]);

  const maxMonthCount = Math.max(1, ...data.byMonth.map((m) => m.total));

  return (
    <div className="flex flex-col gap-6 max-w-[1260px] mx-auto">
      <PageHeader
        eyebrow="Moi Educational Centre · Enrolment Registry"
        title="Overall School Enrolment"
        subtitle="Live school-wide enrolments across Term 1, Term 2, Term 3, mid-term transfers and odd-day enrolments."
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {loading && <LoadingSpinner label="Updating" />}
            <a
              href={`/api/enrolment/export${exportQs}`}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white transition-colors"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              Export Excel (.xlsx)
            </a>
          </div>
        }
      />

      {/* Filters */}
      <Card className="!p-4 flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Academic year"
            value={year}
            onChange={(e) => {
              const v = e.target.value;
              setYear(v);
              void load(v, intake, section);
            }}
            className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
          >
            <option value="all">All academic years</option>
            {data.availableYears.map((y) => (
              <option key={y} value={String(y)}>
                {y} Academic Year
              </option>
            ))}
          </select>

          <select
            aria-label="Intake or timing"
            value={intake}
            onChange={(e) => {
              const v = e.target.value;
              setIntake(v);
              void load(year, v, section);
            }}
            className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
          >
            <option value="all">All intakes (Term 1, 2, 3 &amp; Mid-Term)</option>
            <option value="term_1">Term 1 intakes only</option>
            <option value="term_2">Term 2 intakes only</option>
            <option value="term_3">Term 3 intakes only</option>
            <option value="mid_term_odd">Mid-Term &amp; Odd-Day enrolments only</option>
            {data.availableIntakes.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>

          <select
            aria-label="School section"
            value={section}
            onChange={(e) => {
              const v = e.target.value;
              setSection(v);
              void load(year, intake, v);
            }}
            className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
          >
            <option value="all">All sections</option>
            {data.availableSections.map((s) => (
              <option key={s.id} value={s.slug}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        {/* Quick Term / Mid-Term Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "all", label: "All intakes" },
            { id: "term_1", label: "Term 1" },
            { id: "term_2", label: "Term 2" },
            { id: "term_3", label: "Term 3" },
            { id: "mid_term_odd", label: "Mid-Term & Odd Days" },
          ].map((pill) => {
            const active = intake === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => {
                  setIntake(pill.id);
                  void load(year, pill.id, section);
                }}
                className={`min-h-[34px] rounded-full px-3.5 text-[12px] font-medium border-0 cursor-pointer transition-colors ${
                  active
                    ? "bg-[#7720E9] text-white"
                    : "bg-[var(--mec-page)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </Card>

      {/* Overall Enrolment KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <MetricCard
          label="Overall enrolled"
          value={String(data.summary.totalEnrolled)}
          caption={
            data.summary.totalCapacity > 0
              ? `of ${data.summary.totalCapacity} total places set`
              : "Total learners enrolled"
          }
          icon={<GraduationCap className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Term 1"
          value={String(data.summary.term1)}
          caption="Term 1 intake enrolments"
          icon={<Calendar className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Term 2"
          value={String(data.summary.term2)}
          caption="Term 2 intake enrolments"
          icon={<Calendar className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Term 3"
          value={String(data.summary.term3)}
          caption="Term 3 intake enrolments"
          icon={<Calendar className="w-4 h-4" aria-hidden="true" />}
          accent="green"
        />
        <MetricCard
          label="Mid-Term & Odd Days"
          value={String(data.summary.midTermAndOddDays)}
          caption="Enrolled mid-term or off-cycle"
          icon={<CalendarClock className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
      </div>

      {/* View Switcher */}
      <div
        role="tablist"
        aria-label="Enrolment views"
        className="inline-flex flex-wrap gap-1.5 self-start rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sections"}
          onClick={() => setTab("sections")}
          className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
            tab === "sections"
              ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
              : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
          }`}
        >
          By Section &amp; Grade
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "intakes"}
          onClick={() => setTab("intakes")}
          className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
            tab === "intakes"
              ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
              : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
          }`}
        >
          By Intake &amp; Month
        </button>
        {data.canSeeLearners && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === "learners"}
            onClick={() => setTab("learners")}
            className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
              tab === "learners"
                ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            Enrolled Learners ({data.learners.length})
          </button>
        )}
      </div>

      {/* TAB 1: Section & Grade Matrix */}
      {tab === "sections" && (
        <Card>
          <CardHeader
            title="Enrolment by section, grade and intake"
            subtitle="Covers Term 1, Term 2, Term 3, plus mid-term and odd-day enrolments."
          />
          <div className="w-full overflow-x-auto rounded-[12px] border border-[var(--mec-line)]">
            <table className="w-full border-collapse text-[13px] leading-[20px]">
              <thead>
                <tr className="bg-[#7720E9] text-white">
                  <th scope="col" className="text-left font-semibold px-3.5 py-3 border-r border-white/15">
                    Section
                  </th>
                  <th scope="col" className="text-left font-semibold px-3.5 py-3 border-r border-white/15">
                    Grade
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Term 1
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Term 2
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Term 3
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Mid-Term / Odd
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Grade Total
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3 border-r border-white/15">
                    Section Total
                  </th>
                  <th scope="col" className="text-center font-semibold px-3 py-3">
                    Capacity
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {data.sections.map((sec) =>
                  sec.grades.map((g, idx) => (
                    <tr
                      key={g.gradeId}
                      className={
                        idx % 2 === 1
                          ? "bg-[var(--mec-surface-subtle)]"
                          : "bg-[var(--mec-surface)]"
                      }
                    >
                      {idx === 0 && (
                        <th
                          scope="rowgroup"
                          rowSpan={sec.grades.length}
                          className="text-left font-semibold px-3.5 py-2.5 text-[var(--mec-ink)] bg-[var(--mec-surface)] border-r border-[var(--mec-line)] align-middle whitespace-nowrap"
                        >
                          {sec.sectionName}
                        </th>
                      )}
                      <th
                        scope="row"
                        className="text-left font-medium px-3.5 py-2.5 text-[var(--mec-ink)] border-r border-[var(--mec-line)] whitespace-nowrap"
                      >
                        {g.gradeName}
                      </th>
                      <td className="text-center px-3 py-2.5 tabular-nums border-r border-[var(--mec-line)]">
                        {g.term1 || <span className="text-[var(--mec-muted)]">–</span>}
                      </td>
                      <td className="text-center px-3 py-2.5 tabular-nums border-r border-[var(--mec-line)]">
                        {g.term2 || <span className="text-[var(--mec-muted)]">–</span>}
                      </td>
                      <td className="text-center px-3 py-2.5 tabular-nums border-r border-[var(--mec-line)]">
                        {g.term3 || <span className="text-[var(--mec-muted)]">–</span>}
                      </td>
                      <td className="text-center px-3 py-2.5 tabular-nums border-r border-[var(--mec-line)]">
                        {g.midTermOdd || <span className="text-[var(--mec-muted)]">–</span>}
                      </td>
                      <td className="text-center px-3 py-2.5 font-semibold tabular-nums bg-[var(--mec-blue-tint)] text-[#2457C5] border-r border-[var(--mec-line)]">
                        {g.total}
                      </td>
                      {idx === 0 && (
                        <td
                          rowSpan={sec.grades.length}
                          className="text-center px-3.5 py-2.5 font-bold text-[14px] tabular-nums bg-[var(--mec-purple-tint)] text-[#7720E9] border-r border-[var(--mec-line)] align-middle"
                        >
                          {sec.total}
                        </td>
                      )}
                      <td className="text-center px-3 py-2.5 tabular-nums text-[var(--mec-muted)]">
                        {g.capacity > 0 ? g.capacity : "–"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="bg-[#7720E9] text-white font-bold">
                  <td colSpan={2} className="px-3.5 py-3 border-r border-white/15">
                    OVERALL SCHOOL TOTAL
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.term1}
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.term2}
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.term3}
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.midTermAndOddDays}
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.totalEnrolled}
                  </td>
                  <td className="text-center px-3 py-3 border-r border-white/15 tabular-nums">
                    {data.summary.totalEnrolled}
                  </td>
                  <td className="text-center px-3 py-3 tabular-nums">
                    {data.summary.totalCapacity > 0 ? data.summary.totalCapacity : "–"}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}

      {/* TAB 2: By Intake & Month */}
      {tab === "intakes" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          <Card>
            <CardHeader
              title="All intakes breakdown"
              subtitle="Standard term starts alongside mid-term and unscheduled odd-day enrolments."
            />
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                    <th className="text-left font-semibold py-2.5 pr-2">Intake</th>
                    <th className="text-right font-semibold py-2.5 px-2">On-cycle</th>
                    <th className="text-right font-semibold py-2.5 px-2">Mid-Term / Odd</th>
                    <th className="text-right font-semibold py-2.5 pl-2">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--mec-line)]">
                  {data.byIntake.map((row) => (
                    <tr key={row.intakeId} className="hover:bg-[var(--mec-surface-subtle)]">
                      <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                        {row.name}
                      </th>
                      <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                        {row.standardCount}
                      </td>
                      <td className="text-right py-3 px-2 tabular-nums text-[#2457C5] font-medium">
                        {row.midTermCount}
                      </td>
                      <td className="text-right py-3 pl-2 tabular-nums font-semibold text-[#7720E9]">
                        {row.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Monthly enrolment timeline"
              subtitle="Captures standard intake openings as well as mid-term and odd-day enrolments."
            />
            {data.byMonth.length === 0 ? (
              <EmptyState
                icon={<Users className="w-5 h-5" aria-hidden="true" />}
                title="No enrolments recorded yet"
                description="Once learners are marked Enrolled in the pipeline or applications workflow, their term and mid-term timelines appear here automatically."
                className="border-0 bg-transparent py-8"
              />
            ) : (
              <div className="flex flex-col gap-2.5">
                {data.byMonth.map((m) => {
                  const pct = Math.max(6, Math.round((m.total / maxMonthCount) * 100));
                  return (
                    <div key={m.monthKey} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-medium text-[var(--mec-ink)]">{m.monthLabel}</span>
                        <span className="tabular-nums text-[var(--mec-muted)]">
                          <strong className="text-[var(--mec-ink)]">{m.total}</strong> total
                          {m.midTermOddCount > 0 ? ` (${m.midTermOddCount} mid-term/odd)` : ""}
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-[var(--mec-purple-tint)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#7720E9]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 3: Enrolled Learners Register (permitted roles only) */}
      {tab === "learners" && data.canSeeLearners && (
        <Card className="flex flex-col gap-4">
          <CardHeader
            title="Enrolled learners register"
            subtitle="Every learner enrolled across Term 1, Term 2, Term 3, mid-terms and odd dates."
          />

          <div className="relative max-w-[420px]">
            <Search
              className="w-4 h-4 text-[var(--mec-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search learner, parent, admission no. or grade..."
              aria-label="Search enrolled learners"
              className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-10 pr-3.5 text-[13.5px] text-[var(--mec-ink)]"
            />
          </div>

          {filteredLearners.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" aria-hidden="true" />}
              title="No enrolled learners match this filter"
              description="Enrolled students from Term 1, Term 2, Term 3, or mid-term intakes will appear here."
              className="border-0 bg-transparent py-8"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                    <th className="text-left font-semibold py-2.5 pr-3">Learner</th>
                    <th className="text-left font-semibold py-2.5 px-3">Admission No.</th>
                    <th className="text-left font-semibold py-2.5 px-3">Section &amp; Grade</th>
                    <th className="text-left font-semibold py-2.5 px-3">Intake</th>
                    <th className="text-left font-semibold py-2.5 px-3">Enrolled Date</th>
                    <th className="text-right font-semibold py-2.5 pl-3">Timing</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--mec-line)]">
                  {filteredLearners.map((l) => (
                    <tr key={l.applicationId} className="hover:bg-[var(--mec-surface-subtle)]">
                      <td className="py-3 pr-3">
                        <Link
                          href={`/families/${l.familyId}`}
                          className="font-semibold text-[#7720E9] no-underline hover:underline"
                        >
                          {l.childName}
                        </Link>
                        <div className="text-[12px] text-[var(--mec-muted)]">{l.guardianName}</div>
                      </td>
                      <td className="py-3 px-3 tabular-nums text-[var(--mec-ink)]">
                        {l.admissionNumber || l.reference}
                      </td>
                      <td className="py-3 px-3 text-[var(--mec-ink)]">
                        {l.sectionName} · {l.gradeName}
                      </td>
                      <td className="py-3 px-3 text-[var(--mec-ink)]">{l.intakeName}</td>
                      <td className="py-3 px-3 tabular-nums text-[var(--mec-muted)] whitespace-nowrap">
                        {formatDateNairobi(l.enrolledAt)}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <StatusPill
                          tone={l.timing === "standard" ? "done" : "info"}
                          label={l.timingLabel}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
