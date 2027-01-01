"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Phone, Plus, Search, CheckCircle2, Clock, AlertTriangle } from "lucide-react";
import { MessageReleaseCard } from "@/components/messaging/MessageReleaseCard";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";
import {
  DashboardHeroBanner,
  type DashboardHeroRole,
} from "@/components/dashboard/DashboardHeroBanner";
import { formatTimeNairobi } from "@/lib/format";
import { getCurrentCambridgeTerm, getCurrentNairobiTerm } from "@/lib/current-intake";
import type {
  MyDayAnswerItem,
  MyDayData,
  MyDayFollowUpItem,
  MyDayVisitItem,
} from "@/server/services/my-day-service";

function nairobiGreeting(): string {
  const hour = Number(
    new Date().toLocaleString("en-KE", {
      timeZone: "Africa/Nairobi",
      hour: "numeric",
      hour12: false,
    })
  );
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatNairobiToday(): string {
  return new Date().toLocaleDateString("en-KE", {
    timeZone: "Africa/Nairobi",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatNairobiTime(iso: string): string {
  return formatTimeNairobi(iso);
}

function formatNextFollowUpSentence(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-KE", {
    timeZone: "Africa/Nairobi",
    weekday: "long",
  });
  return `${day} at ${formatTimeNairobi(iso)}`;
}

function formatOverdueLabel(dueIso: string): string {
  const diffMs = Math.max(0, Date.now() - new Date(dueIso).getTime());
  const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  if (days >= 1) return `${days} ${days === 1 ? "day" : "days"} overdue`;
  const hrs = Math.max(1, Math.floor(diffMs / (60 * 60 * 1000)));
  return `${hrs} ${hrs === 1 ? "hr" : "hrs"} overdue`;
}

function defaultTomorrowDatetimeLocal(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`;
}

const SECTION_LABELS: Record<string, string> = {
  "pre-school": "Pre-school",
  primary: "Primary",
  junior: "Junior",
  senior: "Senior",
  cambridge: "Cambridge Education",
};

const VISIT_LABELS: Record<string, string> = {
  tour: "School tour",
  meeting: "Meeting",
  assessment: "Assessment",
};

export function MyDayClient({
  initialData,
  userRole = "admissions_officer",
}: {
  initialData: MyDayData;
  userRole?: DashboardHeroRole;
}) {
  const [data, setData] = useState<MyDayData>(initialData);
  const [ownerFilter, setOwnerFilter] = useState(initialData.selectedOwnerId);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  // Call log modal state
  const [callTarget, setCallTarget] = useState<{
    familyId: string;
    applicationId: string;
    guardianName: string;
    guardianPhone: string | null;
    childName: string;
  } | null>(null);
  const [callOutcome, setCallOutcome] = useState<string>("");
  const [callSummary, setCallSummary] = useState("");
  const [callNotes, setCallNotes] = useState("");
  const [callSaving, setCallSaving] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  // Complete follow-up modal state
  const [finishTarget, setFinishTarget] = useState<MyDayFollowUpItem | null>(null);
  const [finishOutcome, setFinishOutcome] = useState("");
  const [nextTitle, setNextTitle] = useState("");
  const [nextType, setNextType] = useState<"call" | "email" | "meeting" | "other">("call");
  const [nextDue, setNextDue] = useState(() => defaultTomorrowDatetimeLocal());
  const [finishSaving, setFinishSaving] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  // Busy visit ID & alerts expansion
  const [arrivingVisitId, setArrivingVisitId] = useState<string | null>(null);
  const [ackingAlertId, setAckingAlertId] = useState<string | null>(null);
  const [showAllAlerts, setShowAllAlerts] = useState(false);

  const fetchMyDay = useCallback(async (owner: string, query: string) => {
    setLoading(true);
    try {
      const sp = new URLSearchParams();
      if (owner && owner !== "all") sp.set("owner", owner);
      if (query.trim()) sp.set("q", query.trim());
      const res = await fetch(`/api/my-day${sp.toString() ? `?${sp.toString()}` : ""}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json: MyDayData = await res.json();
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const timer = setTimeout(() => {
      void fetchMyDay(ownerFilter, q);
    }, 150);
    return () => clearTimeout(timer);
  }, [ownerFilter, q, fetchMyDay]);

  function openCallLog(target: {
    familyId: string;
    applicationId: string;
    guardianName: string;
    guardianPhone: string | null;
    childName: string;
  }) {
    // On a phone/small viewport, open the phone dialler first and also show the short log
    if (
      typeof window !== "undefined" &&
      window.innerWidth < 768 &&
      target.guardianPhone
    ) {
      window.location.href = `tel:${target.guardianPhone}`;
    }
    setCallTarget(target);
    setCallOutcome("");
    setCallSummary(`Called ${target.guardianName} about ${target.childName}`);
    setCallNotes("");
    setCallError(null);
    setBanner(null);
  }

  async function handleSaveCall(e: React.FormEvent) {
    e.preventDefault();
    if (!callTarget) return;
    if (!callOutcome) {
      setCallError("Choose a call outcome before saving.");
      return;
    }
    setCallSaving(true);
    setCallError(null);
    try {
      const res = await fetch(`/api/families/${callTarget.familyId}/activities`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "call",
          applicationId: callTarget.applicationId,
          outcome: callOutcome,
          summary: callSummary.trim() || `Called ${callTarget.guardianName}`,
          body: callNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setCallError(json.error ?? "Could not log call.");
        return;
      }
      setCallTarget(null);
      setBanner({
        tone: "ok",
        text:
          callOutcome === "answered"
            ? "Call logged and response clock stopped."
            : "Call attempt logged. Response clock stays running until the parent is reached.",
      });
      await fetchMyDay(ownerFilter, q);
    } catch {
      setCallError("Network error. Check your connection and try again.");
    } finally {
      setCallSaving(false);
    }
  }

  async function handleFinishFollowUp(e: React.FormEvent) {
    e.preventDefault();
    if (!finishTarget) return;
    setFinishSaving(true);
    setFinishError(null);
    try {
      const res = await fetch(`/api/families/${finishTarget.familyId}/next-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          completeTaskId: finishTarget.taskId ?? undefined,
          outcome: finishOutcome.trim(),
          applicationId: finishTarget.applicationId,
          nextTitle: nextTitle.trim(),
          nextType,
          nextDueAt: new Date(nextDue).toISOString(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFinishError(json.error ?? "Could not save next step.");
        return;
      }
      setFinishTarget(null);
      setBanner({ tone: "ok", text: "Follow-up completed and next step scheduled." });
      await fetchMyDay(ownerFilter, q);
    } catch {
      setFinishError("Network error. Check your connection and try again.");
    } finally {
      setFinishSaving(false);
    }
  }

  async function handleMarkArrived(visit: MyDayVisitItem) {
    setArrivingVisitId(visit.visitId);
    setBanner(null);
    try {
      const res = await fetch(`/api/visits/${visit.visitId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "attended" }),
      });
      const json = await res.json();
      if (!res.ok) {
        setBanner({ tone: "err", text: json.error ?? "Could not mark visit as arrived." });
        return;
      }
      setBanner({
        tone: "ok",
        text: `${visit.guardianName} marked as arrived and added to family history.`,
      });
      await fetchMyDay(ownerFilter, q);
    } finally {
      setArrivingVisitId(null);
    }
  }

  async function handleAckAlert(alertId: string) {
    setAckingAlertId(alertId);
    try {
      await fetch(`/api/my-day/alerts/${alertId}/ack`, { method: "POST" });
      await fetchMyDay(ownerFilter, q);
    } finally {
      setAckingAlertId(null);
    }
  }

  const firstName = data.viewerName.split(" ")[0] || data.viewerName;
  const sectionsText =
    data.viewerSections.length > 0
      ? `Your sections are ${data.viewerSections.map((s) => SECTION_LABELS[s] ?? s).join(" and ")}.`
      : data.canFilterTeam
        ? "Viewing admissions team work."
        : "";

  const isAllCaughtUp =
    data.answerFirst.length === 0 &&
    data.followUps.length === 0 &&
    data.visitsToday.length === 0 &&
    (data.messagesToRelease?.length ?? 0) === 0 &&
    data.unassignedEnquiries.length === 0 &&
    !q.trim();

  const cbcCurrent = getCurrentNairobiTerm();
  const camCurrent = getCurrentCambridgeTerm();

  return (
    <div className="flex flex-col gap-5 max-w-[1220px] mx-auto">
      {/* Blurred Classroom Hero Header */}
      <DashboardHeroBanner role={userRole}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="inline-flex items-center rounded-full bg-[var(--mec-purple-tint)] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7720E9] backdrop-blur-sm">
                Term {cbcCurrent.term}, {cbcCurrent.year}
              </span>
              <span className="inline-flex items-center rounded-full border border-[var(--mec-line)] bg-[var(--mec-surface)]/85 backdrop-blur-sm px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5]">
                {camCurrent.label}
              </span>
              <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[#2457C5] backdrop-blur-sm">
                ADMISSIONS LIAISON OFFICER
              </span>
            </div>

            <h1 className="m-0 text-[26px] sm:text-[30px] leading-[34px] sm:leading-[38px] tracking-[-0.02em] font-semibold text-[var(--mec-ink)]">
              {nairobiGreeting()}, {firstName}
            </h1>
            <p className="m-0 mt-1 text-[14px] leading-[22px] text-[var(--mec-muted)]">
              {formatNairobiToday()}.{sectionsText ? ` ${sectionsText}` : ""}
            </p>
            {/* Compact mobile summary (matches my-day-phone.html) */}
            <p className="m-0 mt-1 text-[13px] text-[#7720E9] font-medium sm:hidden">
              {data.counts.waitingFirstReply} waiting for a reply, {data.counts.overdueFollowUps}{" "}
              overdue
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {data.canFilterTeam && (
              <select
                aria-label="Filter by owner"
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                className="min-h-[42px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm px-3 text-[13.5px] text-[var(--mec-ink)]"
              >
                <option value="all">Whole team</option>
                <option value="unassigned">Unassigned</option>
                {data.owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}

            <label className="flex items-center gap-2 min-h-[42px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)]/92 backdrop-blur-sm text-[var(--mec-muted)]">
              <Search className="w-[17px] h-[17px] shrink-0" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search families"
                placeholder="Name, phone or estate"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="w-[175px] sm:w-[195px] border-0 bg-transparent text-[13.5px] text-[var(--mec-ink)] focus:outline-none"
              />
            </label>

            <Link
              href="/new-enquiry?mode=new"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] bg-[#7720E9] px-4 text-[13.5px] font-medium !text-white no-underline hover:bg-[#6315CB] shadow-[0_1px_2px_rgba(119,32,233,0.22)] transition-colors"
            >
              <Plus className="w-[17px] h-[17px]" aria-hidden="true" />
              New enquiry
            </Link>
          </div>
        </div>
      </DashboardHeroBanner>

      {/* Top 5 counts — fit all 5 in one row on desktop (Item 16) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        <a
          href="#answer-first"
          className="block rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] px-4 py-3.5 sm:px-5 sm:py-4 no-underline hover:border-[#D2D2DA]"
        >
          <div className="text-[28px] leading-[36px] font-semibold text-[#1D1D1F]">
            {data.counts.waitingFirstReply}
          </div>
          <div className="text-[13px] leading-[20px] text-[#777777]">
            waiting for a first reply
          </div>
        </a>
        <a
          href="#follow-ups"
          className="block rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] px-4 py-3.5 sm:px-5 sm:py-4 no-underline hover:border-[#D2D2DA]"
        >
          <div
            className={`text-[28px] leading-[36px] font-semibold ${
              data.counts.overdueFollowUps > 0 ? "text-[#C4251D]" : "text-[#1D1D1F]"
            }`}
          >
            {data.counts.overdueFollowUps}
          </div>
          <div className="text-[13px] leading-[20px] text-[#777777]">follow-ups overdue</div>
        </a>
        <a
          href="#follow-ups"
          className="block rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] px-4 py-3.5 sm:px-5 sm:py-4 no-underline hover:border-[#D2D2DA]"
        >
          <div className="text-[28px] leading-[36px] font-semibold text-[#1D1D1F]">
            {data.counts.dueTodayFollowUps}
          </div>
          <div className="text-[13px] leading-[20px] text-[#777777]">more due today</div>
        </a>
        <a
          href="#visits-today"
          className="block rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] px-4 py-3.5 sm:px-5 sm:py-4 no-underline hover:border-[#D2D2DA]"
        >
          <div className="text-[28px] leading-[36px] font-semibold text-[#1D1D1F]">
            {data.counts.visitsToday}
          </div>
          <div className="text-[13px] leading-[20px] text-[#777777]">visits today</div>
        </a>
        <a
          href="#messages-to-release"
          className="block rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] px-4 py-3.5 sm:px-5 sm:py-4 no-underline hover:border-[#D2D2DA]"
        >
          <div className="text-[28px] leading-[36px] font-semibold text-[#7720E9]">
            {data.counts.messagesToRelease ?? 0}
          </div>
          <div className="text-[13px] leading-[20px] text-[#777777]">messages to release</div>
        </a>
      </div>

      {/* Feedback banner */}
      {data.canFilterTeam && (data.counts.emailsToSort ?? 0) > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#DEC8FA] bg-[#F3ECFD] px-4 py-3 text-[13px] text-[#4A1296]">
          <div>
            <strong>Emails to sort ({data.counts.emailsToSort})</strong>:{" "}
            {data.counts.emailsNeedsMatching ?? 0} needing matching
            {(data.counts.emailsFailed ?? 0) > 0
              ? `, ${data.counts.emailsFailed} could not be read`
              : ""}
            .
          </div>
          <Link
            href="/emails-to-sort"
            className="inline-flex min-h-[36px] items-center rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium !text-white no-underline hover:bg-[#4A1296]"
          >
            Open Emails to sort
          </Link>
        </div>
      )}

      {banner && (
        <div
          role={banner.tone === "err" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-[10px] border px-4 py-3 text-[13px] ${
            banner.tone === "err"
              ? "border-[#F3C4C0] bg-[#FDECEA] text-[#C4251D]"
              : "border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F]"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="min-h-[30px] rounded-[6px] border border-current/30 bg-white/70 px-2.5 text-[12px] font-medium"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Family search results (finds any family the user may see without changing today's counts) */}
      {q.trim() && (
        <section className="rounded-[12px] border border-[#2457C5] bg-white p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="m-0 text-[16px] leading-[22px] font-semibold text-[#1D1D1F]">
              Matching families for &ldquo;{q.trim()}&rdquo;
              {data.searchResults ? ` (${data.searchResults.length})` : ""}
            </h2>
            <button
              type="button"
              onClick={() => setQ("")}
              className="min-h-[32px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
            >
              Clear search
            </button>
          </div>
          {!data.searchResults || data.searchResults.length === 0 ? (
            <p className="m-0 text-[13px] text-[#777777]">
              No matching families found that you have access to view.
            </p>
          ) : (
            <ul className="m-0 p-0 list-none divide-y divide-[#E8E8ED]">
              {data.searchResults.map((hit) => (
                <li
                  key={hit.familyId}
                  className="py-2.5 first:pt-1 last:pb-0 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/families/${hit.familyId}`}
                      className="text-[14px] font-semibold text-[#7720E9] hover:underline"
                    >
                      {hit.guardianName}
                    </Link>
                    {hit.childrenSummary && (
                      <span className="text-[13px] text-[#777777]"> — {hit.childrenSummary}</span>
                    )}
                    <div className="text-[12px] text-[#777777]">
                      {[hit.guardianPhone, hit.estate, `Owner: ${hit.ownerName}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <Link
                    href={`/families/${hit.familyId}`}
                    className="min-h-[36px] inline-flex items-center rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium !text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
                  >
                    Open record
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* In-app Warnings & Reminders (show first 5 with Show all + true total count) */}
      {data.alerts.length > 0 && (
        <section className="rounded-[12px] border border-[#C7D7F5] bg-[#EDF2FC] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#2457C5]">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Warnings &amp; reminders ({data.totalAlertsCount})</span>
            </div>
            {data.alerts.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllAlerts((prev) => !prev)}
                className="min-h-[30px] rounded-[6px] border border-[#C7D7F5] bg-white px-2.5 text-[12px] font-medium text-[#2457C5] cursor-pointer"
              >
                {showAllAlerts
                  ? "Show first 5"
                  : `Show all (${data.totalAlertsCount})`}
              </button>
            )}
          </div>
          <ul className="m-0 p-0 list-none flex flex-col divide-y divide-[#C7D7F5]">
            {(showAllAlerts ? data.alerts : data.alerts.slice(0, 5)).map((a) => (
              <li
                key={a.id}
                className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-[13px] text-[#2457C5]"
              >
                <div>
                  {a.familyId ? (
                    <Link
                      href={`/families/${a.familyId}`}
                      className="font-medium text-[#2457C5] underline"
                    >
                      {a.message}
                    </Link>
                  ) : (
                    <span>{a.message}</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={ackingAlertId === a.id}
                  onClick={() => void handleAckAlert(a.id)}
                  className="min-h-[32px] rounded-[6px] border border-[#C7D7F5] bg-white px-2.5 text-[12px] font-medium text-[#2457C5] disabled:opacity-50 cursor-pointer"
                >
                  {ackingAlertId === a.id ? "Saving..." : "Acknowledge"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* All caught up empty state */}
      {isAllCaughtUp ? (
        <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-8 text-center">
          <CheckCircle2
            className="w-9 h-9 text-[#17613F] mx-auto mb-2.5"
            aria-hidden="true"
          />
          <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
            All caught up.
          </h2>
          <p className="m-0 mt-1 text-[14px] text-[#777777]">
            {data.nextUpcomingFollowUp
              ? `Your next follow-up is ${formatNextFollowUpSentence(data.nextUpcomingFollowUp.dueAt)}.`
              : "No upcoming follow-ups scheduled."}
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT COLUMN (Answer these first + Follow-ups) */}
          <div className="lg:col-span-8 flex flex-col gap-5">
            {/* Answer these first */}
            <section
              id="answer-first"
              className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                    Answer these first
                  </h2>
                  <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
                    New enquiries, closest to their response target at the top.
                  </p>
                </div>
                {loading && <span className="text-[12px] text-[#777777]">Updating...</span>}
              </div>

              {data.answerFirst.length === 0 ? (
                <p className="m-0 mt-3 pt-3 border-t border-[#E8E8ED] text-[13px] text-[#777777]">
                  No enquiries waiting for a first reply.
                </p>
              ) : (
                <ul className="m-0 mt-3 p-0 list-none">
                  {data.answerFirst.map((item: MyDayAnswerItem) => (
                    <li
                      key={item.applicationId}
                      className="flex items-center justify-between gap-3 py-3.5 border-t border-[#E8E8ED]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] leading-[22px]">
                          <Link
                            href={`/families/${item.familyId}`}
                            className="font-semibold !text-[#1D1D1F] no-underline hover:underline"
                          >
                            {item.guardianName}
                            <span className="font-normal text-[#777777]">
                              {" "}
                              for {item.childName}
                              {item.gradeName ? `, ${item.gradeName}` : ""}
                            </span>
                          </Link>
                        </div>
                        {item.parentQuestion && (
                          <p className="m-0 mt-0.5 text-[13px] leading-[19px] text-[#1D1D1F] line-clamp-2">
                            &ldquo;{item.parentQuestion}&rdquo;
                          </p>
                        )}
                        <div className="text-[13px] leading-[20px] text-[#777777]">
                          {item.firstSourceLabel}
                          {!item.guardianPhone ? " · No phone number yet" : ""}
                          {data.canFilterTeam ? ` · ${item.ownerName}` : ""}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium ${
                              item.clockTone === "overdue"
                                ? "bg-[#FDECEA] text-[#C4251D]"
                                : item.clockTone === "due_soon"
                                  ? "bg-[#EDF2FC] text-[#2457C5]"
                                  : "bg-[#EFEFF4] text-[#777777]"
                            }`}
                          >
                            {item.clockTone === "overdue" ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            )}
                            {item.clockLabel}
                          </span>
                          {item.reopenedForBounce && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              Reopened after bounce
                            </span>
                          )}
                          {item.emailStopped && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              Emails stopped
                            </span>
                          )}
                          {!item.emailStopped && item.emailBlockedReason && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              {item.emailBlockedReason}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Fix 2b & Fix 7: If parent emailed us, show Reply AND Call (when phone exists) */}
                      <div className="flex items-center gap-2 shrink-0">
                        {(item.hasInboundEmail || item.firstChannel === "email" || !item.guardianPhone) &&
                          item.guardianEmail &&
                          !item.emailStopped &&
                          !item.emailBlockedReason && (
                            <Link
                              href={
                                item.inboundEmailId
                                  ? `/families/${item.familyId}?replyTo=${item.inboundEmailId}`
                                  : `/families/${item.familyId}?compose=1`
                              }
                              className="inline-flex items-center justify-center gap-1.5 shrink-0 min-h-[44px] rounded-[8px] bg-[#7720E9] px-3.5 text-[14px] font-medium !text-white no-underline hover:bg-[#4A1296]"
                            >
                              Reply
                            </Link>
                          )}
                        {item.firstChannel === "social_media" &&
                          !item.guardianPhone &&
                          !item.guardianEmail && (
                            <Link
                              href={`/families/${item.familyId}`}
                              className="inline-flex items-center justify-center gap-1.5 shrink-0 min-h-[44px] rounded-[8px] bg-[#7720E9] px-3.5 text-[14px] font-medium !text-white no-underline hover:bg-[#4A1296]"
                            >
                              Open to reply
                            </Link>
                          )}
                        {item.guardianPhone && (
                          <button
                            type="button"
                            aria-label={`Call ${item.guardianName}`}
                            onClick={() =>
                              openCallLog({
                                familyId: item.familyId,
                                applicationId: item.applicationId,
                                guardianName: item.guardianName,
                                guardianPhone: item.guardianPhone,
                                childName: item.childName,
                              })
                            }
                            className="inline-flex items-center justify-center gap-2 shrink-0 cursor-pointer w-12 h-12 rounded-full bg-[#F3ECFD] text-[#7720E9] border-0 sm:w-auto sm:min-h-[44px] sm:rounded-[8px] sm:border sm:border-[#D2D2DA] sm:bg-white sm:px-4 sm:text-[14px] sm:font-medium sm:text-[#1D1D1F] sm:hover:bg-[#F5F5F7]"
                          >
                            <Phone className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                            <span className="hidden sm:inline">Call</span>
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Follow-ups (stalled + overdue + today) */}
            <section
              id="follow-ups"
              className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5"
            >
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                Follow-ups
              </h2>
              <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
                Stalled and overdue first, then due today. Finishing one sets the next step.
              </p>

              {data.followUps.length === 0 ? (
                <p className="m-0 mt-3 pt-3 border-t border-[#E8E8ED] text-[13px] text-[#777777]">
                  No overdue or today&rsquo;s follow-ups.
                </p>
              ) : (
                <ul className="m-0 mt-3 p-0 list-none">
                  {data.followUps.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3.5 border-t border-[#E8E8ED]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] leading-[22px]">
                          <Link
                            href={`/families/${item.familyId}`}
                            className="font-semibold !text-[#1D1D1F] no-underline hover:underline"
                          >
                            {item.guardianName}
                            <span className="font-normal text-[#777777]">
                              {" "}
                              for {item.childName}
                              {item.gradeName ? `, ${item.gradeName}` : ""}
                            </span>
                          </Link>
                        </div>
                        <div className="text-[13px] leading-[20px] text-[#1D1D1F]">
                          {item.title}
                          {!item.guardianPhone ? (
                            <span className="text-[#777777]"> · No phone number yet</span>
                          ) : null}
                          {data.canFilterTeam ? (
                            <span className="text-[#777777]"> · {item.ownerName}</span>
                          ) : null}
                        </div>
                        {item.inboundReply?.preview && (
                          <p className="m-0 mt-0.5 text-[13px] leading-[19px] text-[#777777] line-clamp-2">
                            &ldquo;{item.inboundReply.preview}&rdquo;
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {item.inboundReply && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#EDF2FC] px-2.5 py-0.5 text-[12px] font-medium text-[#2457C5]">
                              Parent replied by email
                            </span>
                          )}
                          {item.emailStopped && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              Emails stopped
                            </span>
                          )}
                          {!item.emailStopped && item.emailBlockedReason && (
                            <span className="inline-flex items-center rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              {item.emailBlockedReason}
                            </span>
                          )}
                          {item.isStalled ? (
                            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              Stalled · {item.stalledDays}d untouched
                            </span>
                          ) : item.isOverdue ? (
                            <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] font-medium text-[#C4251D]">
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              {formatOverdueLabel(item.dueAt)}
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 rounded-[6px] px-2.5 py-0.5 text-[12px] font-medium ${
                                item.isDueSoon
                                  ? "bg-[#EDF2FC] text-[#2457C5]"
                                  : "bg-[#EFEFF4] text-[#777777]"
                              }`}
                            >
                              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                              Today, {formatNairobiTime(item.dueAt)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {!item.emailStopped && !item.emailBlockedReason && item.inboundReply ? (
                          <Link
                            href={`/families/${item.familyId}?replyTo=${item.inboundReply.inboundEmailId}`}
                            className="inline-flex items-center justify-center min-h-[40px] rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium !text-white no-underline hover:bg-[#4A1296]"
                          >
                            Reply
                          </Link>
                        ) : !item.emailStopped && !item.emailBlockedReason && !item.guardianPhone ? (
                          <Link
                            href={`/families/${item.familyId}?compose=1`}
                            className="inline-flex items-center justify-center min-h-[40px] rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium !text-white no-underline hover:bg-[#4A1296]"
                          >
                            Reply
                          </Link>
                        ) : null}
                        {item.guardianPhone ? (
                          <button
                            type="button"
                            aria-label={`Call ${item.guardianName}`}
                            onClick={() =>
                              openCallLog({
                                familyId: item.familyId,
                                applicationId: item.applicationId,
                                guardianName: item.guardianName,
                                guardianPhone: item.guardianPhone,
                                childName: item.childName,
                              })
                            }
                            className="inline-flex items-center justify-center gap-1.5 cursor-pointer w-11 h-11 rounded-full bg-[#F3ECFD] text-[#7720E9] border-0 sm:w-auto sm:min-h-[40px] sm:rounded-[8px] sm:border sm:border-[#D2D2DA] sm:bg-white sm:px-3 sm:text-[13px] sm:font-medium sm:text-[#1D1D1F]"
                          >
                            <Phone className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span className="hidden sm:inline">Call</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setFinishTarget(item);
                            setFinishOutcome("");
                            setFinishError(null);
                            setNextTitle(`Follow up with ${item.guardianName}`);
                            setNextType("call");
                            setNextDue(defaultTomorrowDatetimeLocal());
                          }}
                          className="min-h-[40px] rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium text-white hover:bg-[#6315CB] cursor-pointer"
                        >
                          {item.isStalled ? "Set next step" : "Done"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN (Messages to release + Visits today) */}
          <div className="lg:col-span-4 flex flex-col gap-5">
            <section
              id="messages-to-release"
              className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5 flex flex-col gap-3"
            >
              <div>
                <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                  Messages to release ({data.messagesToRelease?.length ?? 0})
                </h2>
                <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
                  Nothing leaves PREMIUM EDUCATIONAL INSTITUTION CRM until a person releases it.
                </p>
              </div>
              {!data.messagesToRelease || data.messagesToRelease.length === 0 ? (
                <p className="m-0 pt-2 border-t border-[#E8E8ED] text-[13px] text-[#777777]">
                  No messages waiting to release.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {data.messagesToRelease.map((m) => (
                    <MessageReleaseCard
                      key={m.id}
                      msg={m}
                      onChanged={() => fetchMyDay(ownerFilter, q)}
                    />
                  ))}
                </div>
              )}
            </section>

            <section
              id="visits-today"
              className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                  Visits today
                </h2>
                <Link href="/visits" className="text-[13px] font-medium no-underline hover:underline">
                  Open calendar
                </Link>
              </div>

              {data.visitsToday.length === 0 ? (
                <p className="m-0 mt-3 pt-3 border-t border-[#E8E8ED] text-[13px] text-[#777777]">
                  No visits booked for today.
                </p>
              ) : (
                <ul className="m-0 mt-3 p-0 list-none">
                  {data.visitsToday.map((v) => (
                    <li
                      key={v.visitId}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 border-t border-[#E8E8ED] text-[13px]"
                    >
                      <div className="flex items-baseline gap-3 min-w-0 flex-1">
                        <strong className="font-semibold text-[#1D1D1F] whitespace-nowrap">
                          {formatNairobiTime(v.startsAt)}
                        </strong>
                        <div className="min-w-0">
                          <Link
                            href={`/families/${v.familyId}`}
                            className="font-medium !text-[#1D1D1F] no-underline hover:underline"
                          >
                            {VISIT_LABELS[v.type] ?? v.type}, {v.guardianName} &amp; {v.childName}
                          </Link>
                          <div className="text-[12px] text-[#777777]">Host: {v.hostName}</div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <ConvertToApplicationButton
                          applicationId={v.visitId}
                          label="Turn into Application"
                          variant="subtle"
                          size="sm"
                        />
                        <button
                          type="button"
                          disabled={!v.canMarkArrived || arrivingVisitId === v.visitId}
                          title={
                            v.canMarkArrived
                              ? "Mark visit as attended"
                              : "Available from 30 minutes before the visit start time"
                          }
                          onClick={() => void handleMarkArrived(v)}
                          className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[12.5px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {arrivingVisitId === v.visitId ? "Saving..." : "Arrived"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Unassigned open enquiries (Head of Admissions & Super Admin) */}
            {data.canFilterTeam && data.unassignedEnquiries.length > 0 && (
              <section
                id="unassigned-enquiries"
                className="rounded-[12px] border border-[#C7D7F5] bg-white p-4 sm:p-5"
              >
                <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                  Unassigned enquiries ({data.unassignedEnquiries.length})
                </h2>
                <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
                  Open enquiries with no owner yet. Open the record to assign an officer.
                </p>
                <ul className="m-0 mt-3 p-0 list-none">
                  {data.unassignedEnquiries.map((u) => (
                    <li
                      key={u.applicationId}
                      className="flex items-center justify-between gap-3 py-3 border-t border-[#E8E8ED] text-[13px]"
                    >
                      <div className="min-w-0">
                        <Link
                          href={`/families/${u.familyId}`}
                          className="font-semibold !text-[#1D1D1F] no-underline hover:underline"
                        >
                          {u.guardianName}
                          <span className="font-normal text-[#777777]">
                            {" "}
                            for {u.childName}
                            {u.gradeName ? `, ${u.gradeName}` : ""}
                          </span>
                        </Link>
                        <div className="text-[12px] text-[#777777]">
                          {u.reference} · {u.firstSourceLabel}
                        </div>
                      </div>
                      <Link
                        href={`/families/${u.familyId}`}
                        className="shrink-0 min-h-[36px] inline-flex items-center rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium !text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
                      >
                        Assign
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>
      )}

      {/* Call Log Modal (requires outcome: answered stops clock, no_answer keeps clock running) */}
      {callTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="myday-call-title"
        >
          <div className="w-full max-w-md rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 sm:p-6">
            <h2
              id="myday-call-title"
              className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]"
            >
              Log call — {callTarget.guardianName}
            </h2>
            {callTarget.guardianPhone && (
              <p className="m-0 mt-1 text-[13px] text-[#777777]">
                Phone:{" "}
                <a href={`tel:${callTarget.guardianPhone}`} className="font-medium underline">
                  {callTarget.guardianPhone}
                </a>
              </p>
            )}
            <form onSubmit={handleSaveCall} className="mt-4 flex flex-col gap-3.5">
              {callError && (
                <div
                  role="alert"
                  className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]"
                >
                  {callError}
                </div>
              )}
              <div>
                <label
                  htmlFor="myday-call-outcome"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Did you reach the parent?
                </label>
                <select
                  id="myday-call-outcome"
                  required
                  value={callOutcome}
                  onChange={(e) => setCallOutcome(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  <option value="">Choose outcome...</option>
                  <option value="answered">Answered (stops response clock)</option>
                  <option value="no_answer">No answer (clock keeps running)</option>
                  <option value="busy">Busy (clock keeps running)</option>
                  <option value="wrong_number">Wrong number</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="myday-call-summary"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Summary
                </label>
                <input
                  id="myday-call-summary"
                  type="text"
                  required
                  value={callSummary}
                  onChange={(e) => setCallSummary(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="myday-call-notes"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Notes <span className="text-[#777777] font-normal">optional</span>
                </label>
                <textarea
                  id="myday-call-notes"
                  rows={2}
                  value={callNotes}
                  onChange={(e) => setCallNotes(e.target.value)}
                  className="w-full rounded-[10px] border border-[#D2D2DA] p-2.5 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={callSaving}
                  onClick={() => setCallTarget(null)}
                  className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={callSaving}
                  className="min-h-[44px] rounded-[8px] bg-[#7720E9] px-4 text-[14px] font-medium text-white disabled:opacity-60"
                >
                  {callSaving ? "Saving..." : "Save call log"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Finish Follow-Up & Set Next Step Modal */}
      {finishTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="myday-finish-title"
        >
          <div className="w-full max-w-md rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 sm:p-6">
            <h2
              id="myday-finish-title"
              className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]"
            >
              {finishTarget.isStalled ? "Set next step" : "Done, set next step"} —{" "}
              {finishTarget.guardianName}
            </h2>
            <p className="m-0 mt-1 text-[13px] text-[#777777]">
              {finishTarget.childName} · {finishTarget.title}
            </p>
            <form onSubmit={handleFinishFollowUp} className="mt-4 flex flex-col gap-3.5">
              {finishError && (
                <div
                  role="alert"
                  className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]"
                >
                  {finishError}
                </div>
              )}
              {!finishTarget.isStalled && (
                <div>
                  <label
                    htmlFor="myday-finish-outcome"
                    className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                  >
                    Result
                  </label>
                  <input
                    id="myday-finish-outcome"
                    type="text"
                    required
                    placeholder="What happened?"
                    value={finishOutcome}
                    onChange={(e) => setFinishOutcome(e.target.value)}
                    className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                  />
                </div>
              )}
              <div>
                <label
                  htmlFor="myday-next-type"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Next step type
                </label>
                <select
                  id="myday-next-type"
                  value={nextType}
                  onChange={(e) =>
                    setNextType(e.target.value as "call" | "email" | "meeting" | "other")
                  }
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  <option value="call">Call</option>
                  <option value="email">Email</option>
                  <option value="meeting">Meeting</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="myday-next-title"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Next step
                </label>
                <input
                  id="myday-next-title"
                  type="text"
                  required
                  value={nextTitle}
                  onChange={(e) => setNextTitle(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="myday-next-due"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Due date &amp; time
                </label>
                <input
                  id="myday-next-due"
                  type="datetime-local"
                  required
                  value={nextDue}
                  onChange={(e) => setNextDue(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={finishSaving}
                  onClick={() => setFinishTarget(null)}
                  className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={finishSaving}
                  className="min-h-[44px] rounded-[8px] bg-[#7720E9] px-4 text-[14px] font-medium text-white disabled:opacity-60"
                >
                  {finishSaving ? "Saving..." : "Save next step"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
