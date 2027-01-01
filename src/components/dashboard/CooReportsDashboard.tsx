"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Users,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  LoadingSpinner,
  MetricCard,
  NotificationBanner,
} from "@/components/ui/primitives";
import {
  DashboardHeroBanner,
  type DashboardHeroRole,
} from "@/components/dashboard/DashboardHeroBanner";
import type { DashboardData } from "@/server/services/dashboard-service";
import type { InterviewTrackerData } from "@/server/services/interview-tracker-service";
import { InterviewTrackerPanel } from "@/components/applications/InterviewTrackerPanel";
import { getCurrentCambridgeTerm, getCurrentNairobiTerm } from "@/lib/current-intake";

type ReportTab = "summary" | "interviews" | "capacity" | "sources" | "operations";

export type ReportViewerRole = "coo" | "admin" | "super_admin";

const AUDIENCE_COPY: Record<
  ReportViewerRole,
  {
    eyebrow: string;
    roleBadge: string;
    heroRole: DashboardHeroRole;
    title: string;
    subtitlePrefix: string;
    chips: string[];
  }
> = {
  coo: {
    eyebrow: "Chief Operating Officer · Executive Reporting",
    roleBadge: "COO",
    heroRole: "leadership",
    title: "Executive Reports",
    subtitlePrefix:
      "Simplified executive overview of institutional enquiries, admissions conversion, capacity and sources.",
    chips: [
      "Executive Enrolment Totals",
      "Conversion & Funnel Oversight",
      "Board-Ready Exports",
    ],
  },
  admin: {
    eyebrow: "Admin · Simplified Data & Reports",
    roleBadge: "ADMIN",
    heroRole: "head_of_admissions",
    title: "Admissions Data & Reports",
    subtitlePrefix:
      "Simplified read-only view from enquiries through admissions, capacity, sources and response performance.",
    chips: [
      "Admissions Reporting",
      "Intake Capacity & Funnel",
      "Interview & Source Tracking",
    ],
  },
  super_admin: {
    eyebrow: "Super Admin (ICT Officer) · Institutional Reports & Oversight",
    roleBadge: "SUPER ADMIN · ICT OFFICER",
    heroRole: "super_admin",
    title: "System Data & Reports",
    subtitlePrefix:
      "Simplified institutional overview from enquiries to admissions alongside system governance.",
    chips: [
      "Institutional Oversight",
      "User & System Governance",
      "Full Admissions & Reports",
    ],
  },
};

export function CooReportsDashboard({
  initialData,
  interviewTracker,
  audience = "coo",
}: {
  initialData: DashboardData;
  interviewTracker?: InterviewTrackerData;
  audience?: ReportViewerRole;
}) {
  const copy = AUDIENCE_COPY[audience];
  const hasOperationalReports = Boolean(dataHasOps(initialData));
  const router = useRouter();
  const [data, setData] = useState<DashboardData>(initialData);
  const [intakeId, setIntakeId] = useState(initialData.selectedIntakeId);
  const [sectionId, setSectionId] = useState(initialData.selectedSectionId);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<ReportTab>("summary");
  const [exportBusy, setExportBusy] = useState<"pdf" | "xlsx" | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const fetchReport = useCallback(
    async (nextIntake: string, nextSection: string) => {
      setLoading(true);
      try {
        const sp = new URLSearchParams();
        if (nextIntake) sp.set("intake", nextIntake);
        if (nextSection && nextSection !== "all") sp.set("section", nextSection);
        const qs = sp.toString();
        router.replace(qs ? `/dashboard?${qs}` : "/dashboard", { scroll: false });

        const res = await fetch(`/api/dashboard${qs ? `?${qs}` : ""}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const json: DashboardData = await res.json();
          setData(json);
        }
      } finally {
        setLoading(false);
      }
    },
    [router]
  );

  function handleIntakeChange(next: string) {
    setIntakeId(next);
    void fetchReport(next, sectionId);
  }

  function handleSectionChange(next: string) {
    setSectionId(next);
    void fetchReport(intakeId, next);
  }

  async function handleExport(format: "pdf" | "xlsx") {
    setExportError(null);
    setExportBusy(format);
    try {
      const sp = new URLSearchParams();
      sp.set("format", format);
      if (intakeId) sp.set("intake", intakeId);
      if (sectionId && sectionId !== "all") sp.set("section", sectionId);
      const res = await fetch(`/api/dashboard/export?${sp.toString()}`);
      if (!res.ok) {
        setExportError("The report could not be generated. Please try again.");
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disp);
      const filename = match?.[1] ?? `mec-executive-report.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setExportError("The report could not be generated. Please try again.");
    } finally {
      setExportBusy(null);
    }
  }

  const maxWeekCount = Math.max(1, ...data.weeklyEnquiries.weeks.map((w) => w.count));
  const maxFunnelCount = Math.max(1, ...(data.funnel?.rows.map((r) => r.count) ?? [1]));
  const maxLostCount = Math.max(
    1,
    ...(data.lostReasons?.rows.map((r) => r.count ?? 0) ?? [1])
  );

  const daysSoFarWord =
    data.weeklyEnquiries.currentWeekDaysSoFar === 1
      ? "1 day"
      : `${data.weeklyEnquiries.currentWeekDaysSoFar} days`;

  const cbcCurrent = getCurrentNairobiTerm();
  const camCurrent = getCurrentCambridgeTerm();

  return (
    <div className="flex flex-col gap-6 max-w-[1240px] mx-auto">
      <DashboardHeroBanner role={copy.heroRole}>
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="inline-flex items-center rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7720E9] backdrop-blur-sm">
                CBC Term {cbcCurrent.term}, {cbcCurrent.year}
              </span>
              <span className="inline-flex items-center rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5]">
                {camCurrent.label}
              </span>
              <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5] backdrop-blur-sm">
                {copy.roleBadge}
              </span>
              {loading && <LoadingSpinner label="Refreshing" />}
            </div>

            <h1 className="m-0 text-[26px] sm:text-[30px] leading-[34px] sm:leading-[38px] font-semibold tracking-[-0.02em] text-[var(--mec-ink)]">
              {copy.title}
            </h1>
            <p className="m-0 mt-1 text-[14px] leading-[22px] text-[var(--mec-muted)] max-w-[680px]">
              {copy.subtitlePrefix} ({data.baselineSubtitle})
            </p>

            <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
              {copy.chips.map((chip) => (
                <span
                  key={chip}
                  className="rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-3 py-1 text-[11.5px] font-medium text-[var(--mec-muted)]"
                >
                  {chip}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Intake"
              value={intakeId}
              onChange={(e) => handleIntakeChange(e.target.value)}
              className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm px-3.5 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#7720E9]/50 transition-colors"
            >
              {data.intakes.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
              <option value="all">All intakes</option>
              <option value="not_chosen">No intake chosen</option>
            </select>

            <select
              aria-label="Section"
              value={sectionId}
              onChange={(e) => handleSectionChange(e.target.value)}
              className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm px-3.5 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#7720E9]/50 transition-colors"
            >
              <option value="all">All sections</option>
              {data.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </DashboardHeroBanner>

      {exportError && (
        <NotificationBanner tone="error" onDismiss={() => setExportError(null)}>
          {exportError}
        </NotificationBanner>
      )}

      {/* Executive Report Downloads */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-5 shadow-[var(--mec-shadow-xs)] flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0 flex-1">
            <span className="inline-flex w-10 h-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--mec-purple-tint)] text-[#7720E9]">
              <FileText className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-[var(--mec-ink)]">
                Management Summary Report (PDF)
              </div>
              <p className="m-0 mt-0.5 text-[13px] text-[var(--mec-muted)]">
                Board-ready PDF covering {data.selectedIntakeName} enquiries, funnel, places left and sources.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={exportBusy === "pdf"}
            disabled={exportBusy !== null}
            onClick={() => void handleExport("pdf")}
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Download PDF
          </Button>
        </div>

        <div className="rounded-[16px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-5 shadow-[var(--mec-shadow-xs)] flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0 flex-1">
            <span className="inline-flex w-10 h-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--mec-blue-tint)] text-[#2457C5]">
              <FileSpreadsheet className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-[var(--mec-ink)]">
                Executive Data Workbook (.xlsx)
              </div>
              <p className="m-0 mt-0.5 text-[13px] text-[var(--mec-muted)]">
                Structured multi-sheet Excel export of aggregate figures for leadership analysis.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="blue"
            size="sm"
            loading={exportBusy === "xlsx"}
            disabled={exportBusy !== null}
            onClick={() => void handleExport("xlsx")}
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Download Excel
          </Button>
        </div>
      </div>

      {/* Read-only Executive KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total enquiries"
          value={String(data.summary.enquiries)}
          caption={`${data.summary.enquiriesThisWeek} received this week`}
          icon={<Users className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Active applications"
          value={String(data.summary.stillOpen ?? 0)}
          caption="Applications still in progress"
          icon={<FolderOpen className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Enrolled learners"
          value={String(data.summary.enrolled)}
          caption={data.summary.enrolledNote}
          icon={<CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
          accent="green"
        />
        <MetricCard
          label="Response SLA rate"
          value={data.summary.answeredWithinTargetLabel}
          caption={`Median first reply: ${data.summary.medianFirstReplyLabel}`}
          icon={<Clock className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
      </div>

      {/* Report Category Switcher */}
      <div
        role="tablist"
        aria-label="Executive report sections"
        className="inline-flex flex-wrap gap-1.5 self-start rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
      >
        {(
          [
            { id: "summary" as const, label: "Enquiries to Admissions" },
            ...(interviewTracker
              ? [{ id: "interviews" as const, label: "Interview Tracker" }]
              : []),
            { id: "capacity" as const, label: "Capacity & Places" },
            { id: "sources" as const, label: "Sources & Lost Reasons" },
            ...(hasOperationalReports
              ? [{ id: "operations" as const, label: "Officer & Channel SLA" }]
              : []),
          ]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
              tab === t.id
                ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Enrolment & Funnel Report */}
      {tab === "summary" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          <Card className="min-w-0">
            <CardHeader
              title="Weekly enquiry trend"
              subtitle={`Weeks starting Monday. Current week shows ${daysSoFarWord} so far.`}
              action={
                <span className="inline-flex w-8 h-8 items-center justify-center rounded-[10px] bg-[var(--mec-purple-tint)] text-[#7720E9]">
                  <BarChart3 className="w-4 h-4" aria-hidden="true" />
                </span>
              }
            />
            <div
              className="flex items-end gap-2 h-[220px] mt-3 border-b border-[var(--mec-line)] overflow-x-auto pb-0.5"
              role="img"
              aria-label={`Weekly enquiries report, ${data.weeklyEnquiries.weeks.length} weeks shown`}
            >
              {data.weeklyEnquiries.weeks.map((w) => {
                const barHeight = Math.max(
                  w.count > 0 ? 10 : 3,
                  Math.round((w.count / maxWeekCount) * 180)
                );
                return (
                  <div
                    key={w.weekStart}
                    title={`${w.fullLabel}: ${w.count} enquiries`}
                    className="flex flex-col items-center justify-end gap-1.5 h-full min-w-[26px] flex-1"
                  >
                    <span className="text-[11.5px] font-medium tabular-nums text-[var(--mec-ink)]">
                      {w.count}
                    </span>
                    <span
                      className="w-5 sm:w-6 rounded-t-[6px]"
                      style={{
                        height: `${barHeight}px`,
                        background: w.isCurrentWeek ? "#2457C5" : "#7720E9",
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex gap-2 mt-2 text-[11px] text-[var(--mec-muted)]">
              {data.weeklyEnquiries.weeks.map((w) => (
                <span key={w.weekStart} className="flex-1 text-center truncate">
                  {w.label}
                  {w.isCurrentWeek ? "*" : ""}
                </span>
              ))}
            </div>
          </Card>

          {data.funnel && (
            <Card className="min-w-0">
              <CardHeader
                title="Admissions conversion funnel"
                subtitle={data.funnel.biggestDropNote ?? undefined}
              />
              <div className="flex flex-col gap-2">
                {data.funnel.rows.map((row) => {
                  const widthPct =
                    row.count > 0
                      ? Math.max(4, Math.round((row.count / maxFunnelCount) * 86))
                      : 0;
                  return (
                    <div key={row.stage} className="flex items-center gap-3 min-h-[30px]">
                      <span className="w-[152px] shrink-0 text-[13px] text-[var(--mec-ink)]">
                        {row.label}
                      </span>
                      <span className="flex-1 flex items-center gap-2.5 min-w-0">
                        {widthPct > 0 && (
                          <span
                            className="h-3.5 rounded-full bg-[#7720E9]"
                            style={{ width: `${widthPct}%` }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-[13px] font-semibold tabular-nums text-[var(--mec-ink)]">
                          {row.count}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* TAB 1B: Admissions Interview Tracker Report (read-only) */}
      {tab === "interviews" && interviewTracker && (
        <InterviewTrackerPanel initialData={interviewTracker} editable={false} />
      )}

      {/* TAB 2: Capacity & Places Report */}
      {tab === "capacity" && data.placesLeft && (
        <Card className="min-w-0">
          <CardHeader
            title="Capacity & places left report"
            subtitle="Taken means accepted or enrolled. Held means an offer has been issued."
            action={
              data.placesLeft.level === "grade" ? (
                <button
                  type="button"
                  onClick={() => handleSectionChange("all")}
                  className="text-[13px] font-medium text-[#7720E9] hover:underline bg-transparent border-0 cursor-pointer p-0"
                >
                  Show all sections
                </button>
              ) : undefined
            }
          />
          {data.placesLeft.noIntakeSelectedNote ? (
            <p className="m-0 text-[13px] text-[var(--mec-muted)]">
              {data.placesLeft.noIntakeSelectedNote}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px] leading-[20px]">
                <thead>
                  <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                    <th scope="col" className="text-left font-semibold py-2.5 pr-3">
                      {data.placesLeft.level === "grade" ? "Grade" : "Section"}
                    </th>
                    <th scope="col" className="hidden sm:table-cell text-left font-semibold py-2.5 px-3 w-[34%]">
                      Utilisation
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 px-2">
                      Taken
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 px-2">
                      Held
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 pl-2">
                      Places left
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--mec-line)]">
                  {data.placesLeft.rows.map((p) => {
                    const takenPct =
                      p.places > 0 && p.taken !== null
                        ? Math.min(100, (p.taken / p.places) * 100)
                        : 0;
                    const heldPct =
                      p.places > 0 && p.held !== null
                        ? Math.min(100 - takenPct, (p.held / p.places) * 100)
                        : 0;
                    return (
                      <tr key={p.id} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                        <th scope="row" className="text-left font-medium py-3 pr-3 text-[var(--mec-ink)]">
                          {p.level === "section" ? (
                            <button
                              type="button"
                              onClick={() => handleSectionChange(p.id)}
                              className="font-medium text-[#7720E9] hover:underline bg-transparent border-0 p-0 cursor-pointer text-left"
                            >
                              {p.name}
                            </button>
                          ) : (
                            p.name
                          )}
                        </th>
                        <td className="hidden sm:table-cell py-3 px-3">
                          <span className="flex gap-[2px] h-[8px] w-full bg-[var(--mec-purple-tint)] rounded-full overflow-hidden">
                            {takenPct > 0 && (
                              <span style={{ width: `${takenPct}%` }} className="bg-[#7720E9]" />
                            )}
                            {heldPct > 0 && (
                              <span style={{ width: `${heldPct}%` }} className="bg-[#2457C5]" />
                            )}
                          </span>
                        </td>
                        <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                          {p.displayTaken}
                        </td>
                        <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                          {p.displayHeld}
                        </td>
                        <td className="text-right py-3 pl-2 tabular-nums text-[var(--mec-ink)] whitespace-nowrap">
                          {p.left !== null && p.places > 0 ? (
                            <>
                              <strong className="font-semibold">{p.left}</strong> of {p.places}
                            </>
                          ) : (
                            p.displayLeft
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* TAB 3: Sources & Lost Reasons Report */}
      {tab === "sources" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          <Card className="min-w-0">
            <CardHeader
              title="Enquiry sources performance"
              subtitle="Aggregate conversion by first enquiry channel."
            />
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px] leading-[20px]">
                <thead>
                  <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                    <th scope="col" className="text-left font-semibold py-2.5 pr-2">
                      Source
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 px-2">
                      Enquiries
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 px-2">
                      Enrolled
                    </th>
                    <th scope="col" className="text-right font-semibold py-2.5 pl-2">
                      Conversion
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--mec-line)]">
                  {data.sources.map((s) => (
                    <tr key={s.sourceKey} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                      <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                        {s.label}
                      </th>
                      <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                        {s.displayEnquiries}
                      </td>
                      <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                        {s.displayEnrolled}
                      </td>
                      <td className="text-right py-3 pl-2 tabular-nums text-[var(--mec-muted)]">
                        {s.displayConversion}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {data.lostReasons && (
            <Card className="min-w-0">
              <CardHeader
                title="Lost enquiries report"
                subtitle={data.lostReasons.displayTotal}
              />
              {data.lostReasons.suppressedTotal ? null : data.lostReasons.rows.length === 0 ? (
                <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                  No lost enquiries in this selection.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {data.lostReasons.rows.map((row) => {
                    const widthPct =
                      row.count !== null && row.count > 0
                        ? Math.max(6, Math.round((row.count / maxLostCount) * 86))
                        : 0;
                    return (
                      <div key={row.reasonId} className="flex items-center gap-3 min-h-[30px]">
                        <span className="w-[152px] shrink-0 text-[13px] text-[var(--mec-ink)]">
                          {row.label}
                        </span>
                        <span className="flex-1 flex items-center gap-2.5 min-w-0">
                          {widthPct > 0 && (
                            <span
                              className="h-3.5 rounded-full bg-[#2457C5]"
                              style={{ width: `${widthPct}%` }}
                              aria-hidden="true"
                            />
                          )}
                          <span className="text-[13px] font-semibold tabular-nums text-[var(--mec-ink)]">
                            {row.displayCount}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* TAB 4: Officer & Channel SLA Report (Admin & Super Admin only) */}
      {tab === "operations" && hasOperationalReports && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          {data.officers && (
            <Card className="min-w-0">
              <CardHeader
                title="Workload by admissions officer"
                subtitle="Open applications, median first reply and overdue follow-ups."
              />
              {data.officers.length === 0 ? (
                <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                  No active officers in this selection.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[13px] leading-[20px]">
                    <thead>
                      <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                        <th className="text-left font-semibold py-2.5 pr-2">Officer</th>
                        <th className="text-right font-semibold py-2.5 px-2">Open</th>
                        <th className="text-right font-semibold py-2.5 px-2">First reply</th>
                        <th className="text-right font-semibold py-2.5 pl-2">Overdue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--mec-line)]">
                      {data.officers.map((o) => (
                        <tr key={o.ownerId} className="hover:bg-[var(--mec-surface-subtle)]">
                          <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                            {o.name}
                          </th>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {o.openCount}
                          </td>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {o.medianFirstReplyLabel}
                          </td>
                          <td
                            className={`text-right py-3 pl-2 tabular-nums font-medium ${
                              o.overdueCount > 0
                                ? "text-[var(--mec-overdue-fg)]"
                                : "text-[var(--mec-ink)]"
                            }`}
                          >
                            {o.overdueCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {data.firstReplyByChannel && (
            <Card className="min-w-0">
              <CardHeader
                title="First reply speed by channel"
                subtitle="Median working time to first human response."
              />
              {data.firstReplyByChannel.length === 0 ? (
                <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                  No measured enquiries in this selection.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[13px] leading-[20px]">
                    <thead>
                      <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                        <th className="text-left font-semibold py-2.5 pr-2">Channel</th>
                        <th className="text-right font-semibold py-2.5 px-2">First reply</th>
                        <th className="text-right font-semibold py-2.5 px-2">Due</th>
                        <th className="text-right font-semibold py-2.5 pl-2">Missed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--mec-line)]">
                      {data.firstReplyByChannel.map((ch) => (
                        <tr key={ch.channel} className="hover:bg-[var(--mec-surface-subtle)]">
                          <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                            {ch.label}
                          </th>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {ch.medianFirstReplyLabel}
                          </td>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {ch.repliesDue}
                          </td>
                          <td
                            className={`text-right py-3 pl-2 tabular-nums font-medium ${
                              ch.targetsMissed > 0
                                ? "text-[var(--mec-overdue-fg)]"
                                : "text-[var(--mec-ink)]"
                            }`}
                          >
                            {ch.targetsMissed}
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
      )}

      {data.hasSuppressedCells && (
        <p className="m-0 text-[12px] leading-[18px] text-[var(--mec-muted)]">
          Privacy note: counts under 5 are shown as &lt; 5 (and the next smallest row in a single-small-cell group is marked Hidden) so individual families cannot be identified from executive reports.
        </p>
      )}
    </div>
  );
}

function dataHasOps(d: DashboardData): boolean {
  return Boolean(d.officers || d.firstReplyByChannel);
}
