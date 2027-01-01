"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  formatStageLabel,
  getStageIndex,
  type MainPipelineStage,
  PIPELINE_STAGES,
} from "@/lib/pipeline-stages";
import type { PipelineCard, PipelineData } from "@/server/services/pipeline-service";
import { MoveStageModal, type WaitlistPromptInfo } from "./MoveStageModal";
import { SocialFeedPanel } from "./SocialFeedPanel";

const CHANNEL_OPTIONS = [
  { value: "all", label: "All sources" },
  { value: "website", label: "Website" },
  { value: "email", label: "Email" },
  { value: "telephone", label: "Telephone" },
  { value: "walk_in", label: "Walk-in" },
  { value: "open_day", label: "Open day" },
  { value: "qr_code", label: "QR code" },
  { value: "referral", label: "Referral" },
  { value: "social_media", label: "Social media" },
  { value: "other_manual", label: "Other manual" },
];

/** Social media is left out, so its cards name the page instead, such as "Facebook comment". */
const CHANNEL_LABELS: Record<string, string> = {
  website: "Website",
  email: "Email",
  telephone: "Telephone",
  walk_in: "Walk-in",
  open_day: "Open day",
  qr_code: "QR code",
  referral: "Referral",
  other_manual: "Other",
};

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-KE", {
    timeZone: "Africa/Nairobi",
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function formatShortDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-KE", {
    timeZone: "Africa/Nairobi",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatTaskActionVerb(type: string): string {
  switch (type) {
    case "call":
      return "Call";
    case "email":
      return "Email";
    case "meeting":
      return "Meeting";
    default:
      return "Follow up";
  }
}

function formatOverdueDuration(dueIso: string): string {
  const diffMs = Math.max(0, Date.now() - new Date(dueIso).getTime());
  const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  if (days >= 1) return `${days} ${days === 1 ? "day" : "days"}`;
  const hrs = Math.max(1, Math.floor(diffMs / (60 * 60 * 1000)));
  return `${hrs} ${hrs === 1 ? "hr" : "hrs"}`;
}

function CardStatusBadge({ card }: { card: PipelineCard }) {
  if (card.stage === "offer_issued") {
    if (card.offerLapsedAt) {
      return (
        <span className="inline-flex items-center self-start rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#C4251D]">
          Offer lapsed
        </span>
      );
    }
    if (card.offerExpiresAt) {
      const msLeft = new Date(card.offerExpiresAt).getTime() - Date.now();
      const soon = msLeft <= 48 * 60 * 60 * 1000;
      return (
        <span
          className={`inline-flex items-center self-start rounded-[6px] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium ${
            soon ? "bg-[#EDF2FC] text-[#2457C5]" : "bg-[#EFEFF4] text-[#777777]"
          }`}
        >
          Offer lapses {formatShortDate(card.offerExpiresAt)}
        </span>
      );
    }
  }

  if (card.stage === "accepted") {
    return (
      <span className="inline-flex items-center self-start rounded-[6px] bg-[#EFEFF4] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#777777]">
        Create in OnlineSMIS
      </span>
    );
  }

  if (card.stage === "enrolled") {
    return (
      <span className="inline-flex items-center self-start rounded-[6px] bg-[#E6F4EC] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#17613F]">
        {card.admissionNumber ? `Number recorded (${card.admissionNumber})` : "Number recorded"}
      </span>
    );
  }

  if (card.nextTask) {
    const verb = formatTaskActionVerb(card.nextTask.type);
    if (card.nextTask.isOverdue) {
      return (
        <span className="inline-flex items-center self-start rounded-[6px] bg-[#FDECEA] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#C4251D]">
          {verb} overdue {formatOverdueDuration(card.nextTask.dueAt)}
        </span>
      );
    }
    if (card.nextTask.isDueSoon) {
      return (
        <span className="inline-flex items-center self-start rounded-[6px] bg-[#EDF2FC] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#2457C5]">
          {verb} {formatShortDate(card.nextTask.dueAt)}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center self-start rounded-[6px] bg-[#EFEFF4] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#777777]">
        {verb} {formatShortDate(card.nextTask.dueAt)}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center self-start rounded-[6px] bg-[#EFEFF4] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium text-[#777777]">
      No next step set
    </span>
  );
}

interface PipelineClientProps {
  initialData: PipelineData;
  userRole: string;
  initialFilterError?: string | null;
  /** Null for roles that do not sort the social feed */
  initialSocialToReview?: number | null;
}

export function PipelineClient({
  initialData,
  userRole,
  initialFilterError = null,
  initialSocialToReview = null,
}: PipelineClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [data, setData] = useState<PipelineData>(initialData);
  const [loading, setLoading] = useState(false);

  // Filters hydrated from URL
  const [section, setSection] = useState(searchParams.get("section") ?? "all");
  const [intake, setIntake] = useState(
    searchParams.get("intake") ?? initialData.selectedIntakeFilter ?? "all"
  );
  const [grade, setGrade] = useState(searchParams.get("grade") ?? "all");
  const [owner, setOwner] = useState(searchParams.get("owner") ?? "all");
  const [source, setSource] = useState(searchParams.get("source") ?? "all");
  const [tag, setTag] = useState(searchParams.get("tag") ?? "all");
  const [q, setQ] = useState(searchParams.get("q") ?? "");
  const canSortSocial = initialSocialToReview !== null;
  const [socialToReview, setSocialToReview] = useState(initialSocialToReview ?? 0);
  const [view, setView] = useState<"board" | "list" | "social">(() => {
    const requested = searchParams.get("view");
    if (requested === "social" && canSortSocial) return "social";
    return requested === "list" ? "list" : "board";
  });

  // Active stage (highlights stage strip, scrolls column into view on desktop, selects single column on mobile)
  const [activeStage, setActiveStage] = useState<MainPipelineStage>("new");
  const [expandedColumns, setExpandedColumns] = useState<Record<string, boolean>>({});
  const [openExitPanel, setOpenExitPanel] = useState<"waitlisted" | "lost" | null>(null);

  // Drag-and-drop + modal state
  const [draggingCard, setDraggingCard] = useState<PipelineCard | null>(null);
  const [dragOverStage, setDragOverStage] = useState<MainPipelineStage | null>(null);
  const [modalTarget, setModalTarget] = useState<{
    card: PipelineCard;
    initialMode?: "advance" | "backward" | "extend_offer" | "waitlisted" | "lost" | "reopen";
  } | null>(null);

  const [banner, setBanner] = useState<{
    tone: "ok" | "error";
    text: string;
    waitlistPrompt?: WaitlistPromptInfo | null;
  } | null>(() =>
    initialFilterError ? { tone: "error", text: initialFilterError } : null
  );

  const columnRefs = useRef<Record<string, HTMLElement | null>>({});

  const visibleGrades = useMemo(() => {
    if (section === "all") return data.filterOptions.grades;
    return data.filterOptions.grades.filter((g) => g.sectionSlug === section);
  }, [data.filterOptions.grades, section]);

  const buildQueryString = useCallback(
    (overrides?: Partial<Record<string, string>>) => {
      const next = {
        section,
        intake,
        grade,
        owner,
        source,
        tag,
        q,
        view,
        ...overrides,
      };
      const sp = new URLSearchParams();
      if (next.section && next.section !== "all") sp.set("section", next.section);
      if (next.intake) sp.set("intake", next.intake);
      if (next.grade && next.grade !== "all") sp.set("grade", next.grade);
      if (next.owner && next.owner !== "all") sp.set("owner", next.owner);
      if (next.source && next.source !== "all") sp.set("source", next.source);
      if (next.tag && next.tag !== "all") sp.set("tag", next.tag);
      if (next.q.trim()) sp.set("q", next.q.trim());
      if (next.view !== "board") sp.set("view", next.view);
      return sp.toString();
    },
    [section, intake, grade, owner, source, tag, q, view]
  );

  const fetchPipeline = useCallback(async (qs: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/pipeline${qs ? `?${qs}` : ""}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json: PipelineData = await res.json();
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Sync URL and fetch whenever filters change
  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const qs = buildQueryString();
    router.replace(`/pipeline${qs ? `?${qs}` : ""}`, { scroll: false });
    const timer = setTimeout(() => {
      void fetchPipeline(qs);
    }, 150);
    return () => clearTimeout(timer);
  }, [section, intake, grade, owner, source, tag, q, view, buildQueryString, router, fetchPipeline]);

  function handleSelectStage(stageKey: MainPipelineStage) {
    setActiveStage(stageKey);
    const el = columnRefs.current[stageKey];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
    }
  }

  async function handleDropOnStage(targetStage: MainPipelineStage) {
    setDragOverStage(null);
    const card = draggingCard;
    setDraggingCard(null);
    if (!card || !card.canMove) return;

    const fromIdx = getStageIndex(card.stage);
    const toIdx = getStageIndex(targetStage);
    if (fromIdx === toIdx) return;

    const delta = toIdx - fromIdx;
    if (delta !== 1 && delta !== -1) {
      setBanner({
        tone: "error",
        text: "Applications can only move one stage at a time. Stages cannot be skipped.",
      });
      return;
    }

    if (delta === -1) {
      if (!card.canMoveBackward) {
        setBanner({
          tone: "error",
          text: "Only the Head of Admissions or Super Admin can move an application back a stage.",
        });
        return;
      }
      // Backward move requires a reason — open modal pre-selected to backward
      setModalTarget({ card, initialMode: "backward" });
      return;
    }

    // Forward moves that need extra fields -> open modal
    const missingGradeOrIntake =
      !card.gradeId || card.gradeNotSure || !card.intakeId || card.intakeNotSure;
    if (
      card.stage === "new" ||
      targetStage === "offer_issued" ||
      targetStage === "accepted" ||
      targetStage === "enrolled" ||
      (targetStage === "qualified" && missingGradeOrIntake)
    ) {
      setModalTarget({ card, initialMode: "advance" });
      return;
    }

    // Simple 1-step forward move -> call server directly
    setBanner(null);
    try {
      const res = await fetch(`/api/applications/${card.applicationId}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStage: targetStage }),
      });
      const json = await res.json();
      if (!res.ok) {
        setBanner({ tone: "error", text: json.error ?? "Could not move stage." });
        return;
      }
      setBanner({
        tone: "ok",
        text: `${card.childName} moved to ${formatStageLabel(targetStage)}.`,
        waitlistPrompt: json.result?.waitlistPrompt ?? null,
      });
      await fetchPipeline(buildQueryString());
    } catch {
      setBanner({ tone: "error", text: "Network error. Could not move stage." });
    }
  }

  const canSeeAllOwners = userRole === "super_admin" || userRole === "head_of_admissions";

  const header = (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="m-0 text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F]">
          Admissions pipeline
        </h1>
        <p className="m-0 mt-0.5 text-[14px] leading-[22px] text-[#777777]">
          {view === "social" ? (
            "Comments and messages from the school's pages, checked for admissions leads."
          ) : (
            <>
              {data.selectedIntakeName ?? "All intakes"}. {data.openCount} open{" "}
              {data.openCount === 1 ? "application" : "applications"}.
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {view !== "social" && (
          <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[#777777]">
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="flex-none"
            >
              <circle cx="11" cy="11" r="6" />
              <path d="M20 20l-4.5-4.5" />
            </svg>
            <input
              type="search"
              aria-label="Search pipeline"
              placeholder="Name, phone or estate"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="w-[180px] sm:w-[200px] border-0 bg-transparent text-[14px] text-[#1D1D1F] focus:outline-none"
            />
          </label>
        )}

        <div
          role="group"
          aria-label="Pipeline view"
          className="flex rounded-[10px] border border-[#D2D2DA] bg-white p-[3px]"
        >
          <button
            type="button"
            aria-pressed={view === "board"}
            onClick={() => setView("board")}
            className={`min-h-[38px] rounded-[6px] px-3 text-[13px] font-medium ${
              view === "board"
                ? "bg-[#7720E9] text-white"
                : "bg-transparent text-[#1D1D1F] hover:bg-[#F5F5F7]"
            }`}
          >
            Board
          </button>
          <button
            type="button"
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
            className={`min-h-[38px] rounded-[6px] px-3 text-[13px] font-medium ${
              view === "list"
                ? "bg-[#7720E9] text-white"
                : "bg-transparent text-[#1D1D1F] hover:bg-[#F5F5F7]"
            }`}
          >
            List
          </button>
          {canSortSocial && (
            <button
              type="button"
              aria-pressed={view === "social"}
              onClick={() => setView("social")}
              className={`min-h-[38px] rounded-[6px] px-3 text-[13px] font-medium ${
                view === "social"
                  ? "bg-[#7720E9] text-white"
                  : "bg-transparent text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              Social feed{socialToReview > 0 && ` (${socialToReview} to review)`}
            </button>
          )}
        </div>

        <Link
          href="/new-enquiry"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-[#7720E9] px-4 text-[14px] font-medium !text-white no-underline hover:bg-[#6315CB]"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          New enquiry
        </Link>
      </div>
    </header>
  );

  if (view === "social") {
    return (
      <div className="flex flex-col gap-5 max-w-[1440px]">
        {header}
        <SocialFeedPanel
          gradeOptions={data.filterOptions.grades}
          canConnectPages={userRole === "super_admin"}
          onReviewCount={setSocialToReview}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 max-w-[1440px]">
      {header}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div
          role="group"
          aria-label="School section"
          className="flex flex-wrap rounded-[10px] border border-[#D2D2DA] bg-white p-[3px]"
        >
          <button
            type="button"
            aria-pressed={section === "all"}
            onClick={() => {
              setSection("all");
              setGrade("all");
            }}
            className={`min-h-[38px] rounded-[6px] px-3.5 text-[13px] font-medium ${
              section === "all"
                ? "bg-[#7720E9] text-white"
                : "bg-transparent text-[#1D1D1F] hover:bg-[#F5F5F7]"
            }`}
          >
            All
          </button>
          {data.filterOptions.sections.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={section === s.slug}
              onClick={() => {
                setSection(s.slug);
                setGrade("all");
              }}
              className={`min-h-[38px] rounded-[6px] px-3.5 text-[13px] font-medium ${
                section === s.slug
                  ? "bg-[#7720E9] text-white"
                  : "bg-transparent text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>

        <select
          aria-label="Intake"
          value={intake}
          onChange={(e) => setIntake(e.target.value)}
          className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
        >
          <option value="all">All intakes</option>
          <option value="not_chosen">Not chosen yet</option>
          {data.filterOptions.intakes.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Grade"
          value={grade}
          onChange={(e) => setGrade(e.target.value)}
          className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
        >
          <option value="all">All grades</option>
          {visibleGrades.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>

        {canSeeAllOwners && (
          <select
            aria-label="Owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
          >
            <option value="all">All owners</option>
            <option value="unassigned">Unassigned</option>
            {data.filterOptions.owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}

        <select
          aria-label="Source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
        >
          {CHANNEL_OPTIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        {data.filterOptions.tags.length > 0 && (
          <select
            aria-label="Tag"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
          >
            <option value="all">All tags</option>
            {data.filterOptions.tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}

        {loading && <span className="text-[12px] text-[#777777]">Updating...</span>}
      </div>

      {/* Notice when current intake filter hides enquiries with no intake chosen (item 2) */}
      {data.selectedIntakeFilter !== "all" &&
        data.selectedIntakeFilter !== "not_chosen" &&
        data.noIntakeCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#C7D7F5] bg-[#EDF2FC] px-4 py-2.5 text-[13px] text-[#1D1D1F]">
            <span>
              <button
                type="button"
                onClick={() => setIntake("not_chosen")}
                className="cursor-pointer border-0 bg-transparent p-0 font-semibold text-[#2457C5] underline hover:text-[#7720E9]"
              >
                {data.noIntakeCount}{" "}
                {data.noIntakeCount === 1 ? "enquiry has" : "enquiries have"} no intake chosen
              </button>{" "}
              and {data.noIntakeCount === 1 ? "is" : "are"} not shown under{" "}
              {data.selectedIntakeName}.
            </span>
          </div>
        )}

      {/* Feedback / Waitlist prompt banner */}
      {banner && (
        <div
          role={banner.tone === "error" ? "alert" : "status"}
          className={`flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-4 py-3 text-[13px] ${
            banner.tone === "error"
              ? "border-[#F3C4C0] bg-[#FDECEA] text-[#C4251D]"
              : "border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F]"
          }`}
        >
          <div className="flex flex-col gap-1">
            <span className="font-medium">{banner.text}</span>
            {banner.waitlistPrompt && (
              <span>
                A place opened up in {banner.waitlistPrompt.gradeName} (
                {banner.waitlistPrompt.intakeName}).{" "}
                {banner.waitlistPrompt.masked ? (
                  <>
                    The owner of the next waitlisted family (
                    {banner.waitlistPrompt.ownerName ?? "another officer"}) has been given a
                    follow-up task.
                  </>
                ) : (
                  <>
                    Next on the waitlist:{" "}
                    <Link
                      href={`/families/${banner.waitlistPrompt.familyId}`}
                      className="font-semibold underline"
                    >
                      {banner.waitlistPrompt.childName} (#
                      {banner.waitlistPrompt.waitlistPosition ?? 1})
                    </Link>{" "}
                    (follow-up task created for their owner).
                  </>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="min-h-[32px] rounded-[6px] border border-current/30 bg-white/70 px-2.5 text-[12px] font-medium"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Stage Strip (9 counts) */}
      <div
        role="group"
        aria-label="Go to stage"
        className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-[1px] overflow-hidden rounded-[12px] border border-[#E8E8ED] bg-[#E8E8ED]"
      >
        {PIPELINE_STAGES.map((st) => {
          const isSelected = activeStage === st.key;
          return (
            <button
              key={st.key}
              type="button"
              onClick={() => handleSelectStage(st.key)}
              aria-pressed={isSelected}
              className={`min-h-[64px] px-3 py-2.5 text-left transition-colors ${
                isSelected ? "bg-[#F3ECFD]" : "bg-white hover:bg-[#FAFAFC]"
              }`}
            >
              <span className="block text-[19px] leading-[24px] font-semibold text-[#1D1D1F]">
                {data.stageCounts[st.key] ?? 0}
              </span>
              <span className="block text-[12px] leading-[17px] text-[#777777]">
                {st.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* BOARD VIEW */}
      {view === "board" ? (
        <div className="overflow-x-auto pb-3">
          <div className="flex items-start gap-3.5">
            {PIPELINE_STAGES.map((st) => {
              const cards = data.columns[st.key] ?? [];
              const expanded = Boolean(expandedColumns[st.key]);
              const visibleCards = expanded ? cards : cards.slice(0, 6);
              const hiddenCount = cards.length - visibleCards.length;
              const isDropTarget = dragOverStage === st.key;

              // On phone (< 640px), show only the active stage column
              const mobileVisibility = activeStage === st.key ? "flex" : "hidden sm:flex";

              return (
                <section
                  key={st.key}
                  ref={(el) => {
                    columnRefs.current[st.key] = el;
                  }}
                  onDragOver={(e) => {
                    if (!draggingCard) return;
                    e.preventDefault();
                    setDragOverStage(st.key);
                  }}
                  onDragLeave={() => {
                    if (dragOverStage === st.key) setDragOverStage(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleDropOnStage(st.key);
                  }}
                  className={`${mobileVisibility} w-full sm:w-[232px] sm:flex-none flex-col gap-2.5 rounded-[10px] p-1 transition-colors ${
                    isDropTarget ? "bg-[#F3ECFD]" : ""
                  }`}
                >
                  <div className="flex items-baseline justify-between border-b-2 border-[#7720E9] px-0.5 pb-1.5">
                    <h2 className="m-0 text-[14px] leading-[22px] font-semibold text-[#1D1D1F]">
                      {st.label}
                    </h2>
                    <span className="text-[13px] text-[#777777]">{cards.length}</span>
                  </div>

                  {visibleCards.length === 0 ? (
                    <div className="rounded-[10px] border border-dashed border-[#D2D2DA] bg-white/60 px-3 py-5 text-center text-[13px] text-[#777777]">
                      No one at this stage
                    </div>
                  ) : (
                    visibleCards.map((card) => (
                      <article
                        key={card.applicationId}
                        draggable={card.canMove}
                        onDragStart={() => setDraggingCard(card)}
                        onDragEnd={() => {
                          setDraggingCard(null);
                          setDragOverStage(null);
                        }}
                        className={`flex flex-col gap-2 rounded-[10px] border border-[#E8E8ED] bg-white p-3 ${
                          card.canMove ? "cursor-grab active:cursor-grabbing" : ""
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/families/${card.familyId}`}
                            className="text-[14px] leading-[20px] font-semibold !text-[#1D1D1F] no-underline hover:underline"
                          >
                            {card.childName}
                          </Link>
                          <span
                            title={card.ownerName ?? "Unassigned"}
                            className="inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full bg-[#F3ECFD] text-[10px] font-semibold text-[#7720E9]"
                          >
                            {card.ownerInitials}
                          </span>
                        </div>

                        <div className="text-[12px] leading-[18px] text-[#777777]">
                          {card.gradeName ?? (card.gradeNotSure ? "Not sure yet" : "No grade")} ·{" "}
                          {CHANNEL_LABELS[card.firstChannel] ?? card.firstSourceLabel}
                          <br />
                          {card.primaryGuardianName ?? card.familyDisplayName}
                        </div>

                        <CardStatusBadge card={card} />

                        {card.canMove && (
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#EFEFF4]">
                            <span className="text-[11px] text-[#777777]">{card.reference}</span>
                            <button
                              type="button"
                              onClick={() => setModalTarget({ card })}
                              className="min-h-[30px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#7720E9] hover:bg-[#F3ECFD]"
                            >
                              {card.stage === "offer_issued" && card.offerLapsedAt
                                ? "Extend / Lost"
                                : "Move stage"}
                            </button>
                          </div>
                        )}
                      </article>
                    ))
                  )}

                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedColumns((prev) => ({ ...prev, [st.key]: true }))
                      }
                      className="min-h-[44px] rounded-[10px] border border-dashed border-[#D2D2DA] bg-transparent text-[13px] font-medium text-[#7720E9] hover:bg-[#F3ECFD]/50"
                    >
                      Show {hiddenCount} more
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        /* LIST VIEW */
        <div className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] overflow-hidden">
          {data.allMainCards.length === 0 ? (
            <div className="p-8 text-center text-[14px] text-[#777777]">
              No applications match these filters.
            </div>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-[#E8E8ED] bg-[#FAFAFC] text-[12px] font-medium text-[#777777]">
                      <th className="px-4 py-3">Child &amp; family</th>
                      <th className="px-4 py-3">Grade &amp; intake</th>
                      <th className="px-4 py-3">Stage</th>
                      <th className="px-4 py-3">First source</th>
                      <th className="px-4 py-3">Owner</th>
                      <th className="px-4 py-3">Next step / Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.allMainCards.map((card) => (
                      <tr key={card.applicationId} className="border-b border-[#E8E8ED] last:border-0">
                        <td className="px-4 py-3">
                          <Link
                            href={`/families/${card.familyId}`}
                            className="font-semibold text-[#1D1D1F] hover:text-[#7720E9]"
                          >
                            {card.childName}
                          </Link>
                          <div className="text-[12px] text-[#777777]">
                            {card.primaryGuardianName ?? card.familyDisplayName} · {card.reference}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[#1D1D1F]">
                          <div>{card.gradeName ?? (card.gradeNotSure ? "Not sure yet" : "—")}</div>
                          <div className="text-[12px] text-[#777777]">
                            {card.intakeName ?? "—"}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-medium text-[#1D1D1F]">
                          {formatStageLabel(card.stage)}
                        </td>
                        <td className="px-4 py-3 text-[#777777]">
                          {CHANNEL_LABELS[card.firstChannel] ?? card.firstSourceLabel}
                        </td>
                        <td className="px-4 py-3 text-[#1D1D1F]">
                          {card.ownerName ?? "Unassigned"}
                        </td>
                        <td className="px-4 py-3">
                          <CardStatusBadge card={card} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {card.canMove ? (
                            <button
                              type="button"
                              onClick={() => setModalTarget({ card })}
                              className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#7720E9] hover:bg-[#F3ECFD]"
                            >
                              Move stage
                            </button>
                          ) : (
                            <span className="text-[12px] text-[#777777]">View only</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile stacked cards */}
              <div className="flex flex-col divide-y divide-[#E8E8ED] md:hidden">
                {data.allMainCards.map((card) => (
                  <div key={card.applicationId} className="flex flex-col gap-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <Link
                          href={`/families/${card.familyId}`}
                          className="text-[14px] font-semibold text-[#1D1D1F]"
                        >
                          {card.childName}
                        </Link>
                        <div className="text-[12px] text-[#777777]">
                          {card.primaryGuardianName ?? card.familyDisplayName} · {card.reference}
                        </div>
                      </div>
                      <span className="rounded-[6px] bg-[#F3ECFD] px-2.5 py-0.5 text-[12px] font-medium text-[#7720E9]">
                        {formatStageLabel(card.stage)}
                      </span>
                    </div>
                    <div className="text-[12px] text-[#777777]">
                      {card.gradeName ?? "—"} · {card.intakeName ?? "—"} ·{" "}
                      {card.ownerName ?? "Unassigned"}
                    </div>
                    <CardStatusBadge card={card} />
                    {card.canMove && (
                      <button
                        type="button"
                        onClick={() => setModalTarget({ card })}
                        className="mt-1 self-start min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#7720E9]"
                      >
                        Move stage
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Exits bar below the board (Waitlisted & Lost) */}
      <div className="flex flex-wrap items-center gap-x-7 gap-y-2 text-[13px] text-[#777777]">
        <button
          type="button"
          onClick={() =>
            setOpenExitPanel((prev) => (prev === "waitlisted" ? null : "waitlisted"))
          }
          className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-[#7720E9] underline hover:text-[#2457C5]"
        >
          {data.waitlisted.length} waitlisted
        </button>
        <button
          type="button"
          onClick={() => setOpenExitPanel((prev) => (prev === "lost" ? null : "lost"))}
          className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-medium text-[#7720E9] underline hover:text-[#2457C5]"
        >
          {data.lost.length} lost, with reasons
        </button>
        <span>
          Drag a card to move it one stage, or open the record and choose Move stage.
        </span>
      </div>

      {/* Waitlisted Exit Drawer */}
      {openExitPanel === "waitlisted" && (
        <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                Waitlisted ({data.waitlisted.length})
              </h2>
              <p className="m-0 text-[13px] text-[#777777]">
                Kept in order per grade and intake. Reopen when a place frees up.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpenExitPanel(null)}
              className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F]"
            >
              Hide
            </button>
          </div>
          {data.waitlisted.length === 0 ? (
            <p className="m-0 text-[13px] text-[#777777]">No waitlisted applications.</p>
          ) : (
            <div className="flex flex-col divide-y divide-[#E8E8ED]">
              {data.waitlisted.map((card) => (
                <div
                  key={card.applicationId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-[6px] bg-[#F3ECFD] px-2 py-0.5 text-[12px] font-semibold text-[#7720E9]">
                        #{card.waitlistPosition ?? 1}
                      </span>
                      <Link
                        href={`/families/${card.familyId}`}
                        className="text-[14px] font-semibold text-[#1D1D1F]"
                      >
                        {card.childName}
                      </Link>
                      <span className="text-[12px] text-[#777777]">{card.reference}</span>
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#777777]">
                      {card.gradeName ?? "—"} · {card.intakeName ?? "—"} ·{" "}
                      {card.primaryGuardianName ?? card.familyDisplayName} · Owner:{" "}
                      {card.ownerName ?? "Unassigned"}
                    </div>
                  </div>
                  {card.canMove && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setModalTarget({ card, initialMode: "reopen" })}
                        className="min-h-[38px] rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium text-white hover:bg-[#6315CB]"
                      >
                        Reopen
                      </button>
                      <button
                        type="button"
                        onClick={() => setModalTarget({ card, initialMode: "lost" })}
                        className="min-h-[38px] rounded-[8px] border border-[#F3C4C0] bg-white px-3 text-[13px] font-medium text-[#C4251D] hover:bg-[#FDECEA]"
                      >
                        Mark Lost
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Lost Exit Drawer */}
      {openExitPanel === "lost" && (
        <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                Lost, with reasons ({data.lost.length})
              </h2>
              <p className="m-0 text-[13px] text-[#777777]">
                Listed for re-approach at the next intake. Reopening keeps full history.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpenExitPanel(null)}
              className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F]"
            >
              Hide
            </button>
          </div>
          {data.lost.length === 0 ? (
            <p className="m-0 text-[13px] text-[#777777]">No lost applications for these filters.</p>
          ) : (
            <div className="flex flex-col divide-y divide-[#E8E8ED]">
              {data.lost.map((card) => (
                <div
                  key={card.applicationId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/families/${card.familyId}`}
                        className="text-[14px] font-semibold text-[#1D1D1F]"
                      >
                        {card.childName}
                      </Link>
                      <span className="rounded-[6px] bg-[#FDECEA] px-2 py-0.5 text-[12px] font-medium text-[#C4251D]">
                        {card.lostReasonLabel ?? "Lost"}
                      </span>
                      <span className="text-[12px] text-[#777777]">{card.reference}</span>
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#777777]">
                      {card.gradeName ?? "—"} · {card.intakeName ?? "—"} ·{" "}
                      {card.primaryGuardianName ?? card.familyDisplayName}
                      {card.lostReasonNote ? ` — "${card.lostReasonNote}"` : ""}
                    </div>
                  </div>
                  {card.canMove && (
                    <button
                      type="button"
                      onClick={() => setModalTarget({ card, initialMode: "reopen" })}
                      className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#7720E9] hover:bg-[#F3ECFD]"
                    >
                      Reopen
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Move Stage Modal */}
      {modalTarget && (
        <MoveStageModal
          application={modalTarget.card}
          lostReasons={data.filterOptions.lostReasons}
          gradeOptions={data.filterOptions.grades}
          intakeOptions={data.filterOptions.intakes}
          canMoveBackward={modalTarget.card.canMoveBackward}
          initialMode={modalTarget.initialMode}
          onClose={() => setModalTarget(null)}
          onSuccess={async ({ message, waitlistPrompt }) => {
            setModalTarget(null);
            setBanner({ tone: "ok", text: message, waitlistPrompt });
            await fetchPipeline(buildQueryString());
          }}
        />
      )}
    </div>
  );
}
