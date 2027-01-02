"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Users,
} from "lucide-react";
import { formatDateTimeNairobi } from "@/lib/format";
import { getCurrentCambridgeTerm } from "@/lib/current-intake";
import {
  Card,
  CardHeader,
  EmptyState,
  LoadingSpinner,
  MetricCard,
  NotificationBanner,
} from "@/components/ui/primitives";
import { SchoolMediaFeed } from "@/components/dashboard/SchoolMediaFeed";
import {
  DashboardHeroBanner,
  type DashboardHeroRole,
} from "@/components/dashboard/DashboardHeroBanner";
import { InterviewTrackerPanel } from "@/components/applications/InterviewTrackerPanel";
import type {
  DashboardActivityItem,
  DashboardData,
} from "@/server/services/dashboard-service";
import type { SchoolMediaFeedPayload } from "@/server/services/school-media-feed";
import type { InterviewTrackerData } from "@/server/services/interview-tracker-service";

export interface DashboardQuickLink {
  label: string;
  href: string;
  tone: "primary" | "secondary" | "neutral";
}

export function DashboardClient({
  initialData,
  initialMediaFeed,
  interviewTracker,
  userName,
  userRole = "marketing",
  roleOverview,
  quickLinks = [],
}: {
  initialData: DashboardData;
  initialMediaFeed?: SchoolMediaFeedPayload;
  interviewTracker?: InterviewTrackerData;
  userName?: string;
  userRole?: DashboardHeroRole;
  roleOverview?: { roleTitle: string; functions: string[] };
  quickLinks?: DashboardQuickLink[];
}) {
  const router = useRouter();
  const [data, setData] = useState<DashboardData>(initialData);
  const [intakeId, setIntakeId] = useState(initialData.selectedIntakeId);
  const [sectionId, setSectionId] = useState(initialData.selectedSectionId);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"overview" | "activity">("overview");

  // Export dropdown
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const exportBtnRef = useRef<HTMLButtonElement>(null);

  // Activity feed (RPT-07)
  const [activityItems, setActivityItems] = useState<DashboardActivityItem[]>([]);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && exportOpen) {
        setExportOpen(false);
        exportBtnRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [exportOpen]);

  const fetchDashboard = useCallback(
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

  const fetchActivity = useCallback(
    async (offset = 0, append = false) => {
      if (!data.canViewActivity) return;
      setActivityLoading(true);
      try {
        const sp = new URLSearchParams();
        if (intakeId) sp.set("intake", intakeId);
        if (sectionId && sectionId !== "all") sp.set("section", sectionId);
        sp.set("offset", String(offset));
        sp.set("limit", "25");
        const res = await fetch(`/api/dashboard/activity?${sp.toString()}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const json = await res.json();
          setActivityItems((prev) =>
            append ? [...prev, ...(json.items ?? [])] : json.items ?? []
          );
          setActivityHasMore(Boolean(json.hasMore));
        }
      } finally {
        setActivityLoading(false);
      }
    },
    [data.canViewActivity, intakeId, sectionId]
  );

  useEffect(() => {
    if (activeTab === "activity" && data.canViewActivity) {
      void fetchActivity(0, false);
    }
  }, [activeTab, data.canViewActivity, fetchActivity]);

  function handleIntakeChange(next: string) {
    setIntakeId(next);
    void fetchDashboard(next, sectionId);
  }

  function handleSectionChange(next: string) {
    setSectionId(next);
    void fetchDashboard(intakeId, next);
  }

  async function handleExport(format: "pdf" | "xlsx") {
    setExportOpen(false);
    setExportError(null);
    setExportBusy(format);
    try {
      const sp = new URLSearchParams();
      sp.set("format", format);
      if (intakeId) sp.set("intake", intakeId);
      if (sectionId && sectionId !== "all") sp.set("section", sectionId);
      const res = await fetch(`/api/dashboard/export?${sp.toString()}`);
      if (!res.ok) {
        setExportError("The export could not be made. Please try again.");
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disp);
      const filename = match?.[1] ?? `mec-dashboard.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setExportError("The export could not be made. Please try again.");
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

  return (
    <div className="flex flex-col gap-6 max-w-[1260px] mx-auto">
      {/* Apple-inspired Blurred Welcome & Filter Surface */}
      <DashboardHeroBanner role={userRole}>
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="inline-flex items-center rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#2457C5] backdrop-blur-sm">
                {data.selectedIntakeName}
              </span>
              <span className="inline-flex items-center rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5]">
                {getCurrentCambridgeTerm().label}
              </span>
              {roleOverview && (
                <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5] backdrop-blur-sm">
                  {roleOverview.roleTitle}
                </span>
              )}
              {loading && <LoadingSpinner label="Updating" />}
            </div>

            <h1 className="m-0 text-[26px] sm:text-[30px] leading-[34px] sm:leading-[38px] font-semibold tracking-[-0.02em] text-[var(--mec-ink)]">
              {userName ? `Welcome, ${userName}` : "Admissions dashboard"}
            </h1>
            <p className="m-0 mt-1 text-[14px] leading-[22px] text-[var(--mec-muted)]">
              {data.baselineSubtitle}
              {data.isOfficerOwnOnly ? " Showing your assigned enquiries only." : ""}
            </p>

            {roleOverview && roleOverview.functions.length > 0 && (
              <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                {roleOverview.functions.map((fn) => (
                  <span
                    key={fn}
                    className="rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-3 py-1 text-[11.5px] font-medium text-[var(--mec-muted)]"
                  >
                    {fn}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Academic Intake & Section Controls + Export */}
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Intake"
              value={intakeId}
              onChange={(e) => handleIntakeChange(e.target.value)}
              className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm px-3.5 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#2457C5]/50 transition-colors"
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
              className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm px-3.5 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#2457C5]/50 transition-colors"
            >
              <option value="all">All sections</option>
              {data.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            {data.canExport && (
              <div className="relative" ref={exportMenuRef}>
                <button
                  ref={exportBtnRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={exportOpen}
                  disabled={exportBusy !== null}
                  onClick={() => setExportOpen((p) => !p)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-[10px] bg-[#2457C5] px-4 text-[13px] font-medium text-white hover:bg-[#1B469F] cursor-pointer disabled:opacity-60 shadow-[0_1px_2px_rgba(36,87,197,0.2)] transition-colors"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {exportBusy ? "Preparing..." : "Export"}
                </button>
                {exportOpen && (
                  <div
                    role="menu"
                    className="mec-modal-enter absolute left-0 sm:left-auto sm:right-0 mt-2 z-30 w-56 max-w-[calc(100vw-2rem)] rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-lg)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExport("pdf")}
                      className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-left text-[13px] font-medium text-[var(--mec-ink)] bg-transparent border-0 hover:bg-[var(--mec-page)] cursor-pointer"
                    >
                      <FileText className="w-4 h-4 text-[#2457C5]" aria-hidden="true" />
                      PDF for management
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExport("xlsx")}
                      className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-left text-[13px] font-medium text-[var(--mec-ink)] bg-transparent border-0 hover:bg-[var(--mec-page)] cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-[#17613F]" aria-hidden="true" />
                      Excel workbook (.xlsx)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Real Quick Actions bar (role-scoped) */}
        {quickLinks.length > 0 && (
          <div className="mt-5 pt-4 border-t border-[var(--mec-line)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {quickLinks.map((ql) => (
                <Link
                  key={ql.href}
                  href={ql.href}
                  className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-[10px] text-[13px] font-medium no-underline transition-colors ${
                    ql.tone === "primary"
                      ? "bg-[#2457C5] text-white hover:bg-[#1B469F] hover:text-white"
                      : ql.tone === "secondary"
                        ? "bg-[var(--mec-blue-tint)] text-[#2457C5] hover:bg-[#2457C5] hover:text-white"
                        : "bg-[var(--mec-page)] text-[var(--mec-ink)] border border-[var(--mec-line)] hover:border-[#2457C5]/40 hover:text-[#2457C5]"
                  }`}
                >
                  <span>{ql.label}</span>
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
                </Link>
              ))}
            </div>

            {data.canViewActivity && (
              <div
                role="tablist"
                aria-label="Dashboard view"
                className="inline-flex items-center rounded-[11px] bg-[var(--mec-page)] p-1 border border-[var(--mec-line)]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "overview"}
                  onClick={() => setActiveTab("overview")}
                  className={`min-h-[32px] rounded-[8px] px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-all ${
                    activeTab === "overview"
                      ? "bg-[var(--mec-surface)] text-[var(--mec-ink)] shadow-[var(--mec-shadow-xs)]"
                      : "bg-transparent text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                  }`}
                >
                  Overview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "activity"}
                  onClick={() => setActiveTab("activity")}
                  className={`inline-flex items-center gap-1.5 min-h-[32px] rounded-[8px] px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-all ${
                    activeTab === "activity"
                      ? "bg-[var(--mec-surface)] text-[var(--mec-ink)] shadow-[var(--mec-shadow-xs)]"
                      : "bg-transparent text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                  Activity feed
                </button>
              </div>
            )}
          </div>
        )}

        {/* Segmented control fallback when role has activity view but no quick links */}
        {quickLinks.length === 0 && data.canViewActivity && (
          <div className="mt-5 pt-4 border-t border-[var(--mec-line)] flex items-center">
            <div
              role="tablist"
              aria-label="Dashboard view"
              className="inline-flex items-center rounded-[11px] bg-[var(--mec-page)] p-1 border border-[var(--mec-line)]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "overview"}
                onClick={() => setActiveTab("overview")}
                className={`min-h-[32px] rounded-[8px] px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-all ${
                  activeTab === "overview"
                    ? "bg-[var(--mec-surface)] text-[var(--mec-ink)] shadow-[var(--mec-shadow-xs)]"
                    : "bg-transparent text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "activity"}
                onClick={() => setActiveTab("activity")}
                className={`inline-flex items-center gap-1.5 min-h-[32px] rounded-[8px] px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-all ${
                  activeTab === "activity"
                    ? "bg-[var(--mec-surface)] text-[var(--mec-ink)] shadow-[var(--mec-shadow-xs)]"
                    : "bg-transparent text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                }`}
              >
                <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                Activity feed
              </button>
            </div>
          </div>
        )}
      </DashboardHeroBanner>

      {exportError && (
        <NotificationBanner tone="error" onDismiss={() => setExportError(null)}>
          {exportError}
        </NotificationBanner>
      )}

      {/* No-intake notice when current intake filter excludes enquiries with no intake chosen */}
      {data.summary.noIntakeCount > 0 &&
        intakeId !== "all" &&
        intakeId !== "not_chosen" && (
          <NotificationBanner tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>{data.summary.noIntakeCount}</strong>{" "}
                {data.summary.noIntakeCount === 1 ? "enquiry has" : "enquiries have"} no intake
                chosen yet and {data.summary.noIntakeCount === 1 ? "is" : "are"} not included in{" "}
                {data.selectedIntakeName}.
              </span>
              <button
                type="button"
                onClick={() => handleIntakeChange("not_chosen")}
                className="text-[13px] font-semibold text-[#2457C5] underline bg-transparent border-0 cursor-pointer p-0"
              >
                View no-intake enquiries
              </button>
            </div>
          </NotificationBanner>
        )}

      {activeTab === "activity" && data.canViewActivity ? (
        <Card>
          <CardHeader
            title="Live activity feed"
            subtitle="Every enquiry, reply, offer and enrolment as it happens."
          />
          {activityLoading && activityItems.length === 0 ? (
            <div className="py-6">
              <LoadingSpinner label="Loading activity..." />
            </div>
          ) : activityItems.length === 0 ? (
            <EmptyState
              icon={<Activity className="w-5 h-5" aria-hidden="true" />}
              title="No activity recorded yet"
              description="Enquiries, calls, offers and enrolments matching this filter will appear here."
              className="border-0 bg-transparent py-8"
            />
          ) : (
            <ul className="m-0 p-0 list-none divide-y divide-[var(--mec-line)]">
              {activityItems.map((item) => (
                <li
                  key={item.id}
                  className="py-3.5 flex flex-wrap items-baseline justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] text-[var(--mec-ink)]">
                      <Link
                        href={`/families/${item.familyId}`}
                        className="font-semibold text-[#2457C5] hover:underline no-underline"
                      >
                        {item.guardianName ?? "Family"}
                      </Link>
                      {item.childName ? (
                        <span className="text-[var(--mec-muted)]">
                          {" "}
                          ({item.childName}
                          {item.reference ? `, ${item.reference}` : ""})
                        </span>
                      ) : null}
                      {" — "}
                      <span>{item.summary}</span>
                    </div>
                    {item.body && (
                      <p className="m-0 mt-1 text-[13px] text-[var(--mec-muted)] line-clamp-2">
                        {item.body}
                      </p>
                    )}
                    <div className="text-[12px] text-[var(--mec-muted)] mt-1">
                      {item.actorName}
                      {item.outcome ? ` · Outcome: ${item.outcome}` : ""}
                    </div>
                  </div>
                  <span className="text-[12px] text-[var(--mec-muted)] whitespace-nowrap">
                    {formatDateTimeNairobi(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {activityHasMore && (
            <div className="mt-4 pt-3 border-t border-[var(--mec-line)]">
              <button
                type="button"
                disabled={activityLoading}
                onClick={() => void fetchActivity(activityItems.length, true)}
                className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-4 text-[13px] font-medium text-[var(--mec-ink)] hover:border-[#2457C5] hover:text-[#2457C5] cursor-pointer disabled:opacity-50"
              >
                {activityLoading ? "Loading..." : "Load more"}
              </button>
            </div>
          )}
        </Card>
      ) : (
        <>
          {/* Top KPI Grid (Strictly MEC Purple, MEC Blue, Green, Red — zero yellow/orange) */}
          <div
            className={`grid gap-4 ${
              data.isMarketingOnly
                ? "grid-cols-1 sm:grid-cols-2"
                : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5"
            }`}
          >
            <MetricCard
              label="Enquiries"
              value={String(data.summary.enquiries)}
              caption={`${data.summary.enquiriesThisWeek} new this week`}
              href={data.summary.links.enquiries}
              icon={<Users className="w-4 h-4" aria-hidden="true" />}
              accent="purple"
            />
            {data.summary.stillOpen !== null && (
              <MetricCard
                label="Pending applications"
                value={String(data.summary.stillOpen)}
                caption="applications still open"
                href={data.summary.links.stillOpen}
                icon={<FolderOpen className="w-4 h-4" aria-hidden="true" />}
                accent="blue"
              />
            )}
            <MetricCard
              label="Enrolled"
              value={String(data.summary.enrolled)}
              caption={data.summary.enrolledNote}
              href={data.summary.links.enrolled}
              icon={<CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
              accent="green"
            />
            {!data.isMarketingOnly && (
              <>
                <MetricCard
                  label="Response target"
                  value={data.summary.answeredWithinTargetLabel}
                  caption={data.summary.answeredWithinTargetNote}
                  href={data.summary.links.answeredWithinTarget}
                  icon={<Clock className="w-4 h-4" aria-hidden="true" />}
                  accent="blue"
                />
                <MetricCard
                  label="Overdue follow-ups"
                  value={String(data.summary.overdueFollowUps ?? 0)}
                  caption="follow-ups overdue"
                  valueClassName={
                    (data.summary.overdueFollowUps ?? 0) > 0
                      ? "text-[var(--mec-overdue-fg)]"
                      : "text-[var(--mec-ink)]"
                  }
                  href={data.summary.links.overdueFollowUps}
                  icon={<AlertCircle className="w-4 h-4" aria-hidden="true" />}
                  accent={(data.summary.overdueFollowUps ?? 0) > 0 ? "red" : "purple"}
                />
              </>
            )}
          </div>

          {/* Main 2-column analytics grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* 1. Enquiries each week */}
            <Card className="min-w-0">
              <CardHeader
                title="Enquiries each week"
                subtitle={`Weeks starting Monday. The current week shows ${daysSoFarWord} so far.`}
                action={
                  <span className="inline-flex w-8 h-8 items-center justify-center rounded-[10px] bg-[var(--mec-purple-tint)] text-[#2457C5]">
                    <BarChart3 className="w-4 h-4" aria-hidden="true" />
                  </span>
                }
              />

              <div
                className="flex items-end gap-2 h-[220px] mt-3 border-b border-[var(--mec-line)] overflow-x-auto pb-0.5"
                role="img"
                aria-label={`Weekly enquiries chart, ${data.weeklyEnquiries.weeks.length} weeks shown`}
              >
                {data.weeklyEnquiries.weeks.map((w) => {
                  const barHeight = Math.max(
                    w.count > 0 ? 10 : 3,
                    Math.round((w.count / maxWeekCount) * 180)
                  );
                  const barInner = (
                    <div className="flex flex-col items-center justify-end gap-1.5 h-full min-w-[26px] flex-1">
                      <span className="text-[11.5px] font-medium tabular-nums text-[var(--mec-ink)]">
                        {w.count}
                      </span>
                      <span
                        className="w-5 sm:w-6 rounded-t-[6px] transition-all duration-200"
                        style={{
                          height: `${barHeight}px`,
                          background: w.isCurrentWeek
                            ? "repeating-linear-gradient(45deg, #2457C5, #2457C5 4px, #5E89E3 4px, #5E89E3 8px)"
                            : "#2457C5",
                        }}
                      />
                    </div>
                  );

                  const tooltip = `${w.fullLabel}: ${w.count} ${w.count === 1 ? "enquiry" : "enquiries"}${w.isCurrentWeek ? ` (${daysSoFarWord} so far)` : ""}`;
                  return w.href ? (
                    <Link
                      key={w.weekStart}
                      href={w.href}
                      title={`${tooltip}. Open the list`}
                      className="flex-1 h-full no-underline hover:opacity-85"
                    >
                      {barInner}
                    </Link>
                  ) : (
                    <div key={w.weekStart} title={tooltip} className="flex-1 h-full">
                      {barInner}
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
              <p className="m-0 mt-1.5 text-[11.5px] text-[var(--mec-muted)]">
                * Current week ({daysSoFarWord} so far) shown in MEC Blue.
              </p>
              <table className="sr-only">
                <caption>Enquiries each week</caption>
                <thead>
                  <tr>
                    <th>Week</th>
                    <th>Enquiries</th>
                  </tr>
                </thead>
                <tbody>
                  {data.weeklyEnquiries.weeks.map((w) => (
                    <tr key={w.weekStart}>
                      <td>
                        {w.fullLabel}
                        {w.isCurrentWeek ? ` (${daysSoFarWord} so far)` : ""}
                      </td>
                      <td>{w.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            {/* 2. How far families get (Funnel) */}
            {data.funnel && (
              <Card className="min-w-0">
                <CardHeader
                  title="Admissions funnel"
                  subtitle={data.funnel.biggestDropNote ?? undefined}
                />

                <div className="flex flex-col gap-1.5">
                  {data.funnel.rows.map((row) => {
                    const widthPct =
                      row.count > 0
                        ? Math.max(4, Math.round((row.count / maxFunnelCount) * 86))
                        : 0;
                    const content = (
                      <>
                        <span className="w-[144px] sm:w-[158px] shrink-0 text-[13px] text-[var(--mec-ink)]">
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
                            {row.count}
                          </span>
                        </span>
                      </>
                    );

                    return row.href ? (
                      <Link
                        key={row.stage}
                        href={row.href}
                        title={`${row.label}: ${row.count}. Open the list`}
                        className="flex items-center gap-3 min-h-[32px] no-underline hover:bg-[var(--mec-page)] rounded-[8px] px-2 -mx-2 transition-colors"
                      >
                        {content}
                      </Link>
                    ) : (
                      <div key={row.stage} className="flex items-center gap-3 min-h-[32px]">
                        {content}
                      </div>
                    );
                  })}
                </div>
              </Card>
            )}

            {/* 3. Where they come from */}
            <Card className="min-w-0">
              <CardHeader
                title="Enquiry sources"
                subtitle="By first source. Conversion is enrolled divided by enquiries."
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
                          {s.href ? (
                            <Link
                              href={s.href}
                              className="!text-[var(--mec-ink)] no-underline hover:text-[#2457C5] hover:underline"
                            >
                              {s.label}
                            </Link>
                          ) : (
                            s.label
                          )}
                        </th>
                        <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                          {s.href ? (
                            <Link
                              href={s.href}
                              className="font-semibold text-[#2457C5] no-underline hover:underline"
                            >
                              {s.displayEnquiries}
                            </Link>
                          ) : (
                            s.displayEnquiries
                          )}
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

            {/* 3b. Campaigns & source labels */}
            {data.campaigns && data.campaigns.length > 0 && (
              <Card className="min-w-0">
                <CardHeader
                  title="Campaigns & source labels"
                  subtitle="Exact first source label captured on each enquiry."
                />
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[13px] leading-[20px]">
                    <thead>
                      <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                        <th scope="col" className="text-left font-semibold py-2.5 pr-2">
                          Label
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
                      {data.campaigns.map((c) => (
                        <tr key={c.label} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                          <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                            {c.label}
                          </th>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {c.displayEnquiries}
                          </td>
                          <td className="text-right py-3 px-2 tabular-nums text-[var(--mec-ink)]">
                            {c.displayEnrolled}
                          </td>
                          <td className="text-right py-3 pl-2 tabular-nums text-[var(--mec-muted)]">
                            {c.displayConversion}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}

            {/* 4. Places left */}
            {data.placesLeft && (
              <Card className="min-w-0">
                <CardHeader
                  title="Capacity & places left"
                  subtitle="Taken means accepted or enrolled. Held means an offer is out."
                  action={
                    data.placesLeft.level === "grade" ? (
                      <button
                        type="button"
                        onClick={() => handleSectionChange("all")}
                        className="text-[12.5px] font-medium text-[#2457C5] hover:underline bg-transparent border-0 cursor-pointer p-0"
                      >
                        All sections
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
                          <th scope="col" className="text-left font-semibold py-2.5 pr-2 sm:w-[24%]">
                            {data.placesLeft.level === "grade" ? "Grade" : "Section"}
                          </th>
                          <th scope="col" className="hidden sm:table-cell text-left font-semibold py-2.5 px-2 w-[32%]">
                            Filled
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5 sm:px-2">
                            Taken
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5 sm:px-2">
                            Held
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 pl-1.5 sm:pl-2">
                            Left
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
                              <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                                <div>
                                  {p.level === "section" ? (
                                    <button
                                      type="button"
                                      onClick={() => handleSectionChange(p.id)}
                                      className="font-medium text-[#2457C5] hover:underline bg-transparent border-0 p-0 cursor-pointer text-left"
                                    >
                                      {p.name}
                                    </button>
                                  ) : p.href ? (
                                    <Link
                                      href={p.href}
                                      className="!text-[var(--mec-ink)] no-underline hover:underline"
                                    >
                                      {p.name}
                                    </Link>
                                  ) : (
                                    p.name
                                  )}
                                </div>
                                {p.untrackedNote && (
                                  <div className="text-[11px] leading-[15px] font-normal text-[var(--mec-muted)] mt-0.5">
                                    {p.untrackedHref ? (
                                      <Link
                                        href={p.untrackedHref}
                                        className="text-[#2457C5] underline hover:text-[#2457C5]"
                                      >
                                        {p.untrackedNote}
                                      </Link>
                                    ) : (
                                      p.untrackedNote
                                    )}
                                  </div>
                                )}
                              </th>
                              <td className="hidden sm:table-cell py-3 px-2">
                                <span
                                  role="img"
                                  aria-label={
                                    p.places === 0
                                      ? `${p.name}: no places set`
                                      : `${p.name}: ${p.displayTaken} taken, ${p.displayHeld} held, ${p.displayLeft}`
                                  }
                                  className="flex gap-[2px] h-[8px] w-full bg-[var(--mec-purple-tint)] rounded-full overflow-hidden"
                                >
                                  {takenPct > 0 && (
                                    <span
                                      style={{ width: `${takenPct}%` }}
                                      className="bg-[#2457C5]"
                                    />
                                  )}
                                  {heldPct > 0 && (
                                    <span
                                      style={{ width: `${heldPct}%` }}
                                      className="bg-[#5E89E3]"
                                    />
                                  )}
                                </span>
                              </td>
                              <td className="text-right py-3 px-1.5 sm:px-2 tabular-nums text-[var(--mec-ink)]">
                                {p.href ? (
                                  <Link
                                    href={p.href}
                                    className="font-semibold text-[#2457C5] no-underline hover:underline"
                                  >
                                    {p.displayTaken}
                                  </Link>
                                ) : (
                                  p.displayTaken
                                )}
                              </td>
                              <td className="text-right py-3 px-1.5 sm:px-2 tabular-nums text-[var(--mec-ink)]">
                                {p.displayHeld}
                              </td>
                              <td className="text-right py-3 pl-2 tabular-nums text-[var(--mec-ink)] whitespace-nowrap">
                                {p.left !== null && p.places > 0 ? (
                                  <>
                                    <strong className="font-semibold">{p.left}</strong> of {p.places}
                                  </>
                                ) : (
                                  <>
                                    <span className="sm:hidden">{p.shortDisplayLeft}</span>
                                    <span className="hidden sm:inline">{p.displayLeft}</span>
                                  </>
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

            {/* 5. Why families were lost */}
            {data.lostReasons && (
              <Card className="min-w-0">
                <CardHeader
                  title="Why families were lost"
                  subtitle={data.lostReasons.displayTotal}
                />

                {data.lostReasons.suppressedTotal ? null : data.lostReasons.rows.length === 0 ? (
                  <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                    No lost enquiries in this selection.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {data.lostReasons.rows.map((row) => {
                      const widthPct =
                        row.count !== null && row.count > 0
                          ? Math.max(6, Math.round((row.count / maxLostCount) * 86))
                          : 0;
                      const inner = (
                        <>
                          <span className="w-[144px] sm:w-[158px] shrink-0 text-[13px] text-[var(--mec-ink)]">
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
                        </>
                      );

                      return row.href ? (
                        <Link
                          key={row.reasonId}
                          href={row.href}
                          title={`${row.label}: ${row.displayCount}. Open the list`}
                          className="flex items-center gap-3 min-h-[32px] no-underline hover:bg-[var(--mec-page)] rounded-[8px] px-2 -mx-2 transition-colors"
                        >
                          {inner}
                        </Link>
                      ) : (
                        <div key={row.reasonId} className="flex items-center gap-3 min-h-[32px]">
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            )}

            {/* 6. Officer performance */}
            {data.officers && (
              <Card className="min-w-0">
                <CardHeader
                  title="Admissions workload by officer"
                  subtitle="Open applications, median first reply and overdue follow-ups."
                />
                {data.officers.length === 0 ? (
                  <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                    No active officers with enquiries in this selection.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12.5px] sm:text-[13px] leading-[20px]">
                      <thead>
                        <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                          <th scope="col" className="text-left font-semibold py-2.5 pr-2">
                            Officer
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5">
                            Open
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5">
                            First reply
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5">
                            Missed
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 pl-1.5">
                            Overdue
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--mec-line)]">
                        {data.officers.map((o) => (
                          <tr key={o.ownerId} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                            <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                              {o.openHref ? (
                                <Link
                                  href={o.openHref}
                                  className="!text-[var(--mec-ink)] no-underline hover:underline"
                                >
                                  {o.name}
                                </Link>
                              ) : (
                                o.name
                              )}
                            </th>
                            <td className="text-right py-3 px-1.5 tabular-nums text-[var(--mec-ink)]">
                              {o.openHref ? (
                                <Link
                                  href={o.openHref}
                                  className="font-semibold text-[#2457C5] no-underline hover:underline"
                                >
                                  {o.openCount}
                                </Link>
                              ) : (
                                o.openCount
                              )}
                            </td>
                            <td className="text-right py-3 px-1.5 tabular-nums text-[var(--mec-ink)] whitespace-nowrap">
                              {o.medianFirstReplyLabel}
                            </td>
                            <td
                              className={`text-right py-3 px-1.5 tabular-nums font-medium ${
                                o.targetsMissed > 0
                                  ? "text-[var(--mec-overdue-fg)]"
                                  : "text-[var(--mec-ink)]"
                              }`}
                            >
                              {o.targetsMissed}
                            </td>
                            <td className="text-right py-3 pl-1.5 tabular-nums">
                              {o.overdueHref ? (
                                <Link
                                  href={o.overdueHref}
                                  className={`font-semibold no-underline hover:underline ${
                                    o.overdueCount > 0
                                      ? "text-[var(--mec-overdue-fg)]"
                                      : "text-[var(--mec-ink)]"
                                  }`}
                                >
                                  {o.overdueCount}
                                </Link>
                              ) : (
                                o.overdueCount
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="m-0 mt-3 text-[12px] leading-[18px] text-[var(--mec-muted)]">
                  First reply is the median, in working hours. Overall median:{" "}
                  <strong className="text-[var(--mec-ink)]">
                    {data.summary.medianFirstReplyLabel}
                  </strong>
                  .
                </p>
              </Card>
            )}

            {/* 7. First reply by channel */}
            {data.firstReplyByChannel && (
              <Card className="min-w-0">
                <CardHeader
                  title="First reply by channel"
                  subtitle="Median working time to first reply by a person, and targets missed."
                />
                {data.firstReplyByChannel.length === 0 ? (
                  <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                    No measured enquiries in this selection.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12.5px] sm:text-[13px] leading-[20px]">
                      <thead>
                        <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                          <th scope="col" className="text-left font-semibold py-2.5 pr-2">
                            Channel
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5">
                            First reply
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 px-1.5">
                            Replies due
                          </th>
                          <th scope="col" className="text-right font-semibold py-2.5 pl-1.5">
                            Missed
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--mec-line)]">
                        {data.firstReplyByChannel.map((ch) => (
                          <tr key={ch.channel} className="hover:bg-[var(--mec-surface-subtle)] transition-colors">
                            <th scope="row" className="text-left font-medium py-3 pr-2 text-[var(--mec-ink)]">
                              {ch.label}
                            </th>
                            <td className="text-right py-3 px-1.5 tabular-nums text-[var(--mec-ink)] whitespace-nowrap">
                              {ch.medianFirstReplyLabel}
                            </td>
                            <td className="text-right py-3 px-1.5 tabular-nums text-[var(--mec-ink)]">
                              {ch.repliesDue}
                            </td>
                            <td
                              className={`text-right py-3 pl-1.5 tabular-nums font-medium ${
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

          {/* Admissions Interview Tracker Report (read-only for Communications/ICT Officer) */}
          {interviewTracker && (
            <InterviewTrackerPanel initialData={interviewTracker} editable={false} />
          )}

          {/* Website & Social Media Feed for Moi Educational Centre */}
          {initialMediaFeed && <SchoolMediaFeed initialFeed={initialMediaFeed} />}

          {/* Privacy disclosure note when small numbers are suppressed */}
          {data.hasSuppressedCells && (
            <p className="m-0 text-[12px] leading-[18px] text-[var(--mec-muted)]">
              Privacy note: counts under 5 are shown as &lt; 5. Where only one row in a group is
              under 5, the next smallest row is also marked Hidden so individual families cannot be
              worked out by subtraction. Top figures, weekly bars, stage totals and places left
              remain exact.
            </p>
          )}
        </>
      )}
    </div>
  );
}
