"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  Calendar,
  CalendarDays,
  CalendarRange,
  Clock,
  ExternalLink,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Tablet,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  LoadingSpinner,
  PageHeader,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  INQUIRY_PERIOD_OPTIONS,
  type InquiriesOverviewData,
  type InquiryPeriodKey,
  type InquiryTrendBucket,
} from "@/lib/inquiries-overview-constants";
import { NewEnquiryClient } from "@/components/enquiry/NewEnquiryClient";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";

function stageTone(stage: string): "on_track" | "due_soon" | "overdue" | "done" | "info" | "purple" {
  if (stage === "enrolled" || stage === "offer_accepted") return "done";
  if (stage === "lost") return "overdue";
  if (stage === "new") return "purple";
  if (stage === "application_in_progress" || stage === "documents_submitted" || stage === "interview_or_assessment") {
    return "info";
  }
  return "due_soon";
}

export function InquiriesWorkspaceClient({
  initialData,
  initialMode = "data",
}: {
  initialData: InquiriesOverviewData;
  initialMode?: "data" | "new";
}) {
  const [data, setData] = useState<InquiriesOverviewData>(initialData);
  const [mode, setMode] = useState<"data" | "new">(
    initialData.canCreate && initialMode === "new" ? "new" : "data"
  );
  const [period, setPeriod] = useState<InquiryPeriodKey>(initialData.selectedPeriod);
  const [section, setSection] = useState<string>(initialData.selectedSectionSlug);
  const [channel, setChannel] = useState<string>(initialData.selectedChannel);
  const [q, setQ] = useState<string>(initialData.searchQuery);
  const [loading, setLoading] = useState(false);

  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstMountRef = useRef(true);

  const loadSummary = useCallback(
    async (opts?: {
      period?: InquiryPeriodKey;
      section?: string;
      channel?: string;
      q?: string;
    }) => {
      const nextPeriod = opts?.period ?? period;
      const nextSection = opts?.section ?? section;
      const nextChannel = opts?.channel ?? channel;
      const nextQ = opts?.q ?? q;

      setLoading(true);
      try {
        const sp = new URLSearchParams();
        sp.set("period", nextPeriod);
        if (nextSection && nextSection !== "all") sp.set("section", nextSection);
        if (nextChannel && nextChannel !== "all") sp.set("channel", nextChannel);
        if (nextQ.trim()) sp.set("q", nextQ.trim());

        const res = await fetch(`/api/enquiries/summary?${sp.toString()}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const json: InquiriesOverviewData = await res.json();
          setData(json);
        }
      } finally {
        setLoading(false);
      }
    },
    [period, section, channel, q]
  );

  // Debounced live search
  useEffect(() => {
    if (firstMountRef.current) {
      firstMountRef.current = false;
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      void loadSummary({ q });
    }, 220);
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [q, loadSummary]);

  function selectPeriod(next: InquiryPeriodKey, openDataTab = false) {
    setPeriod(next);
    if (openDataTab) setMode("data");
    void loadSummary({ period: next });
  }

  function selectSection(next: string) {
    setSection(next);
    void loadSummary({ section: next });
  }

  function selectChannel(next: string) {
    setChannel(next);
    void loadSummary({ channel: next });
  }

  const activeSeries: { title: string; subtitle: string; rows: InquiryTrendBucket[] } =
    period === "daily"
      ? {
          title: "Daily Inquiries — Last 14 Days",
          subtitle: "Day-by-day inquiry volume in Africa/Nairobi time.",
          rows: data.dailySeries,
        }
      : period === "weekly"
        ? {
            title: "Weekly Inquiries — Last 8 Weeks",
            subtitle: "Monday–Sunday weekly inquiry accumulation.",
            rows: data.weeklySeries,
          }
        : period === "monthly"
          ? {
              title: "Monthly Inquiries — Last 6 Months",
              subtitle: "Calendar month inquiry totals.",
              rows: data.monthlySeries,
            }
          : {
              title: "Termly Inquiries — All Academic Intakes",
              subtitle: `CBC (${data.contextLabels.cbcTermLabel}) & Cambridge Education (${data.contextLabels.cambridgeTermLabel}).`,
              rows: data.termlySeries,
            };

  const maxSeriesCount = Math.max(1, ...activeSeries.rows.map((r) => r.count));
  const maxSectionCount = Math.max(1, ...data.bySection.map((s) => s.count));
  const maxChannelCount = Math.max(1, ...data.byChannel.map((c) => c.count));

  const kpiCards: Array<{
    key: InquiryPeriodKey;
    label: string;
    value: number;
    caption: string;
    icon: React.ReactNode;
    accentClass: string;
  }> = [
    {
      key: "daily",
      label: "Daily Inquiries",
      value: data.counts.daily,
      caption: `Today · ${data.contextLabels.todayLabel}`,
      icon: <Clock className="w-4 h-4" aria-hidden="true" />,
      accentClass: "bg-[var(--mec-purple-tint)] text-[#7720E9]",
    },
    {
      key: "weekly",
      label: "Weekly Inquiries",
      value: data.counts.weekly,
      caption: `This week · ${data.contextLabels.weekLabel}`,
      icon: <CalendarDays className="w-4 h-4" aria-hidden="true" />,
      accentClass: "bg-[var(--mec-blue-tint)] text-[#2457C5]",
    },
    {
      key: "monthly",
      label: "Monthly Inquiries",
      value: data.counts.monthly,
      caption: `This month · ${data.contextLabels.monthLabel}`,
      icon: <Calendar className="w-4 h-4" aria-hidden="true" />,
      accentClass: "bg-[var(--mec-blue-tint)] text-[#2457C5]",
    },
    {
      key: "termly",
      label: "Termly Inquiries",
      value: data.counts.termly,
      caption: `${data.contextLabels.cbcTermLabel} · ${data.contextLabels.cambridgeTermLabel}`,
      icon: <CalendarRange className="w-4 h-4" aria-hidden="true" />,
      accentClass: "bg-[var(--mec-done-bg)] text-[var(--mec-done-fg)]",
    },
  ];

  return (
    <div className="flex flex-col gap-6 max-w-[1260px] mx-auto">
      <PageHeader
        eyebrow={
          data.canCreate
            ? "Admissions · Live Inquiries & Data Entry"
            : "Admissions · Live Inquiries Data (Read-Only Report)"
        }
        title="Inquiries"
        subtitle={
          data.canCreate
            ? "View live daily, weekly, monthly and termly inquiries across every section (including Cambridge Education) and record new parent inquiries."
            : "Live simplified view of daily, weekly, monthly and termly school inquiries across all sections and channels."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {loading && <LoadingSpinner label="Updating" />}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadSummary()}
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Refresh
            </Button>
            {data.canCreate && (
              <>
                <Link
                  href="/reception"
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[13px] font-medium text-[var(--mec-ink)] no-underline hover:border-[#7720E9]/50 transition-colors"
                >
                  <Tablet className="w-3.5 h-3.5 text-[#7720E9]" aria-hidden="true" />
                  Reception tablet
                </Link>
                <Button
                  type="button"
                  variant={mode === "new" ? "blue" : "primary"}
                  size="sm"
                  onClick={() => setMode(mode === "new" ? "data" : "new")}
                >
                  {mode === "new" ? (
                    <>
                      <BarChart3 className="w-4 h-4" aria-hidden="true" />
                      View Inquiries Data
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" aria-hidden="true" />
                      Enter New Inquiry
                    </>
                  )}
                </Button>
              </>
            )}
          </div>
        }
      />

      {/* Always-visible Live Daily / Weekly / Monthly / Termly Inquiries Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((card) => {
          const isSelected = mode === "data" && period === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => selectPeriod(card.key, true)}
              className={`text-left rounded-[16px] border p-5 transition-all cursor-pointer shadow-[var(--mec-shadow-xs)] ${
                isSelected
                  ? "border-[#7720E9] bg-[var(--mec-surface)] ring-1 ring-[#7720E9]"
                  : "border-[var(--mec-line)] bg-[var(--mec-surface)] hover:border-[#7720E9]/45"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[var(--mec-muted)]">
                  {card.label}
                </span>
                <span
                  className={`inline-flex w-8 h-8 items-center justify-center rounded-[10px] ${card.accentClass}`}
                >
                  {card.icon}
                </span>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between gap-2">
                <span className="text-[30px] leading-[36px] font-semibold tracking-[-0.02em] text-[var(--mec-ink)]">
                  {card.value}
                </span>
                <span className="text-[11px] font-semibold text-[#7720E9]">
                  {isSelected ? "Viewing" : "View →"}
                </span>
              </div>
              <div className="mt-1 text-[11.5px] text-[var(--mec-muted)] truncate">
                {card.caption}
              </div>
            </button>
          );
        })}
      </div>

      {/* Mode Switcher for Data-Input Staff */}
      {data.canCreate && (
        <div
          role="tablist"
          aria-label="Inquiries workspace mode"
          className="inline-flex flex-wrap gap-1.5 self-start rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-1.5 shadow-[var(--mec-shadow-xs)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "data"}
            onClick={() => setMode("data")}
            className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
              mode === "data"
                ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            <BarChart3 className="w-4 h-4" aria-hidden="true" />
            Current Inquiries Data ({data.counts.allTime})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "new"}
            onClick={() => setMode("new")}
            className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-[10px] px-4 text-[13px] font-medium border-0 cursor-pointer transition-all ${
              mode === "new"
                ? "bg-[#7720E9] text-white shadow-[0_2px_8px_rgba(119,32,233,0.24)]"
                : "bg-transparent text-[var(--mec-muted)] hover:bg-[var(--mec-page)] hover:text-[var(--mec-ink)]"
            }`}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Enter New Inquiry
          </button>
        </div>
      )}

      {mode === "new" && data.canCreate ? (
        <NewEnquiryClient
          embedded
          onSaved={() => {
            void loadSummary();
          }}
        />
      ) : (
        <>
          {/* Period Filter Bar + Section / Channel / Search Filters */}
          <Card className="!p-4 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Inquiry time period">
                {INQUIRY_PERIOD_OPTIONS.map((opt) => {
                  const active = period === opt.key;
                  const badgeCount =
                    opt.key === "daily"
                      ? data.counts.daily
                      : opt.key === "weekly"
                        ? data.counts.weekly
                        : opt.key === "monthly"
                          ? data.counts.monthly
                          : opt.key === "termly"
                            ? data.counts.termly
                            : data.counts.allTime;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => selectPeriod(opt.key)}
                      className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-full px-3.5 text-[12.5px] font-medium border-0 cursor-pointer transition-colors ${
                        active
                          ? "bg-[#7720E9] text-white"
                          : "bg-[var(--mec-page)] text-[var(--mec-muted)] hover:text-[var(--mec-ink)]"
                      }`}
                    >
                      <span>{opt.shortLabel}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-[var(--mec-surface)] text-[var(--mec-ink)]"
                        }`}
                      >
                        {badgeCount}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Filter inquiries by school section"
                  value={section}
                  onChange={(e) => selectSection(e.target.value)}
                  className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
                >
                  <option value="all">All sections</option>
                  {data.availableSections.map((s) => (
                    <option key={s.id} value={s.slug}>
                      {s.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter inquiries by channel"
                  value={channel}
                  onChange={(e) => selectChannel(e.target.value)}
                  className="min-h-[38px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
                >
                  <option value="all">All channels</option>
                  {data.availableChannels.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>

                <label className="flex items-center gap-2 min-h-[38px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[var(--mec-muted)]">
                  <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <input
                    type="search"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Search parent, child, ref..."
                    aria-label="Search inquiries"
                    className="w-[175px] sm:w-[210px] border-0 bg-transparent text-[13px] text-[var(--mec-ink)] focus:outline-none"
                  />
                </label>
              </div>
            </div>
          </Card>

          {/* Breakdown Charts: Selected Period Trend + By Section & Channel */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-7 flex flex-col gap-4">
              <CardHeader
                title={activeSeries.title}
                subtitle={activeSeries.subtitle}
              />
              <div className="flex flex-col gap-2.5">
                {activeSeries.rows.map((bucket) => {
                  const pct = Math.round((bucket.count / maxSeriesCount) * 100);
                  return (
                    <div key={bucket.key} className="grid grid-cols-12 items-center gap-2.5">
                      <div className="col-span-4 sm:col-span-4 min-w-0">
                        <div
                          className={`text-[12.5px] truncate ${
                            bucket.isCurrent
                              ? "font-semibold text-[#7720E9]"
                              : "font-medium text-[var(--mec-ink)]"
                          }`}
                        >
                          {bucket.label}
                        </div>
                        {bucket.sublabel && (
                          <div className="text-[11px] text-[var(--mec-muted)] truncate">
                            {bucket.sublabel}
                          </div>
                        )}
                      </div>
                      <div className="col-span-6 sm:col-span-6">
                        <div className="h-2.5 w-full rounded-full bg-[var(--mec-page)] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              bucket.isCurrent ? "bg-[#7720E9]" : "bg-[#2457C5]"
                            }`}
                            style={{ width: `${bucket.count > 0 ? Math.max(6, pct) : 0}%` }}
                          />
                        </div>
                      </div>
                      <div className="col-span-2 text-right text-[13px] font-semibold text-[var(--mec-ink)]">
                        {bucket.count}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>

            <div className="lg:col-span-5 flex flex-col gap-5">
              {/* By Section (includes Cambridge Education) */}
              <Card className="flex flex-col gap-3">
                <CardHeader
                  title="By School Section"
                  subtitle="Click a section to filter inquiries below."
                />
                <div className="flex flex-col gap-2">
                  {data.bySection.map((sec) => {
                    const pct = Math.round((sec.count / maxSectionCount) * 100);
                    const isSelected = section === sec.key;
                    return (
                      <button
                        key={sec.key}
                        type="button"
                        onClick={() => selectSection(isSelected ? "all" : sec.key)}
                        className={`w-full text-left rounded-[10px] border px-3 py-2 transition-colors cursor-pointer ${
                          isSelected
                            ? "border-[#7720E9] bg-[var(--mec-purple-tint)]"
                            : "border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] hover:border-[#7720E9]/45"
                        }`}
                      >
                        <div className="flex items-center justify-between text-[12.5px] mb-1">
                          <span className="font-medium text-[var(--mec-ink)]">{sec.label}</span>
                          <span className="font-semibold text-[#7720E9]">{sec.count}</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--mec-page)] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#7720E9]"
                            style={{ width: `${sec.count > 0 ? Math.max(6, pct) : 0}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Card>

              {/* By Channel */}
              <Card className="flex flex-col gap-3">
                <CardHeader
                  title="By Inquiry Channel"
                  subtitle="Source breakdown for the selected period."
                />
                {data.byChannel.length === 0 ? (
                  <p className="m-0 text-[13px] text-[var(--mec-muted)]">
                    No channel activity recorded for this period yet.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {data.byChannel.map((ch) => {
                      const pct = Math.round((ch.count / maxChannelCount) * 100);
                      const isSelected = channel === ch.key;
                      return (
                        <button
                          key={ch.key}
                          type="button"
                          onClick={() => selectChannel(isSelected ? "all" : ch.key)}
                          className={`w-full text-left rounded-[10px] border px-3 py-2 transition-colors cursor-pointer ${
                            isSelected
                              ? "border-[#2457C5] bg-[var(--mec-blue-tint)]"
                              : "border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] hover:border-[#2457C5]/45"
                          }`}
                        >
                          <div className="flex items-center justify-between text-[12.5px] mb-1">
                            <span className="font-medium text-[var(--mec-ink)]">{ch.label}</span>
                            <span className="font-semibold text-[#2457C5]">{ch.count}</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--mec-page)] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#2457C5]"
                              style={{ width: `${ch.count > 0 ? Math.max(6, pct) : 0}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          </div>

          {/* Current Inquiries Live Table */}
          <Card className="!p-0 overflow-hidden">
            <div className="p-5 sm:p-6 pb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--mec-line)]">
              <div>
                <h2 className="m-0 text-[16px] leading-[24px] font-semibold text-[var(--mec-ink)]">
                  Current Inquiries ({data.totalMatching})
                </h2>
                <p className="m-0 mt-0.5 text-[13px] text-[var(--mec-muted)]">
                  Showing {data.items.length} of {data.totalMatching} matching inquiries for{" "}
                  <strong className="text-[var(--mec-ink)]">
                    {INQUIRY_PERIOD_OPTIONS.find((o) => o.key === period)?.label ?? "Selected period"}
                  </strong>
                  .
                </p>
              </div>
              {data.canCreate && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setMode("new")}
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  New Inquiry
                </Button>
              )}
            </div>

            {data.items.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Layers className="w-6 h-6" aria-hidden="true" />}
                  title="No inquiries in this view yet"
                  description={
                    period !== "all"
                      ? "Switch to All Inquiries to view every record, or record a new inquiry."
                      : "Once inquiries arrive from the website, social media, calls or admissions staff, they will appear here automatically."
                  }
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {period !== "all" && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => selectPeriod("all")}
                        >
                          View All Inquiries ({data.counts.allTime})
                        </Button>
                      )}
                      {data.canCreate && (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => setMode("new")}
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          Enter New Inquiry
                        </Button>
                      )}
                    </div>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">
                  <thead>
                    <tr className="border-b border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] text-left text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                      <th className="py-3 px-4">Reference &amp; Date</th>
                      <th className="py-3 px-4">Parent / Guardian</th>
                      <th className="py-3 px-4">Learner &amp; Section</th>
                      <th className="py-3 px-4">Intake</th>
                      <th className="py-3 px-4">Channel &amp; Source</th>
                      <th className="py-3 px-4">Stage</th>
                      {(data.canOpenFamily || data.canConvertToApplication) && (
                        <th className="py-3 px-4 text-right">Actions</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--mec-line)]">
                    {data.items.map((row) => (
                      <tr
                        key={row.applicationId}
                        className="hover:bg-[var(--mec-page)]/60 transition-colors"
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-semibold text-[var(--mec-ink)]">
                            {row.reference}
                          </div>
                          <div className="text-[11.5px] text-[var(--mec-muted)]">
                            {formatDateTimeNairobi(row.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-[var(--mec-ink)]">
                            {row.guardianName}
                          </div>
                          {row.guardianPhone && (
                            <div className="text-[11.5px] text-[var(--mec-muted)]">
                              {row.guardianPhone}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-[var(--mec-ink)]">{row.childName}</div>
                          <div className="text-[11.5px] text-[var(--mec-muted)]">
                            {row.sectionName} · {row.gradeName}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-[var(--mec-ink)]">
                          {row.intakeName}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-[var(--mec-ink)]">
                            {row.channelLabel}
                          </div>
                          <div className="text-[11.5px] text-[var(--mec-muted)] max-w-[190px] truncate">
                            {row.sourceLabel}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <StatusPill tone={stageTone(row.stage)} label={row.stageLabel} />
                        </td>
                        {(data.canOpenFamily || data.canConvertToApplication) && (
                          <td className="py-3 px-4 whitespace-nowrap text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              {data.canOpenFamily && (
                                <Link
                                  href={`/families/${row.familyId}`}
                                  className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--mec-ink)] no-underline hover:border-[#7720E9] hover:text-[#7720E9]"
                                >
                                  Open
                                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                </Link>
                              )}
                              {data.canConvertToApplication && (
                                <ConvertToApplicationButton
                                  applicationId={row.applicationId}
                                  size="sm"
                                />
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
