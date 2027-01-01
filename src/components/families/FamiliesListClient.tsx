"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bookmark, Columns2, Plus, Search, Trash2 } from "lucide-react";
import {
  Button,
  Card,
  Input,
  Select,
  Skeleton,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateNairobi, formatDateTimeNairobi, formatPhoneDisplay } from "@/lib/format";
import type { FamilyListItem } from "@/server/services/family-service";
import type { OverdueFollowUpTaskRow } from "@/server/services/overdue-service";
import { FAMILY_FLAGS } from "@/lib/family-flags";
import { FlagPills } from "./FamilyFlagsCard";
import { FamilyMergeModal } from "./FamilyMergeModal";

const STAGE_OPTIONS = [
  { value: "", label: "All stages" },
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "qualified", label: "Qualified" },
  { value: "application_started", label: "Application started" },
  { value: "application_complete", label: "Application complete" },
  { value: "interview_or_assessment", label: "Interview or assessment" },
  { value: "offer_issued", label: "Offer issued" },
  { value: "accepted", label: "Accepted" },
  { value: "enrolled", label: "Enrolled" },
  { value: "waitlisted", label: "Waitlisted" },
  { value: "lost", label: "Lost" },
];

const CHANNEL_OPTIONS = [
  { value: "", label: "All sources" },
  { value: "website", label: "Website" },
  { value: "email", label: "Email" },
  { value: "telephone", label: "Telephone" },
  { value: "walk_in", label: "Walk-in" },
  { value: "open_day", label: "Open day" },
  { value: "qr_code", label: "QR code" },
  { value: "referral", label: "Referral" },
  { value: "social_media", label: "Social media" },
  { value: "other_manual", label: "Another way" },
];

type ColumnKey =
  | "family"
  | "phone"
  | "estate"
  | "children"
  | "intake"
  | "stage"
  | "source"
  | "owner"
  | "last_contact";

const ALL_COLUMNS: Array<{ key: ColumnKey; label: string }> = [
  { key: "family", label: "Family & guardian" },
  { key: "phone", label: "Phone" },
  { key: "estate", label: "Estate" },
  { key: "children", label: "Children" },
  { key: "intake", label: "Intake" },
  { key: "stage", label: "Stage" },
  { key: "source", label: "First source" },
  { key: "owner", label: "Owner" },
  { key: "last_contact", label: "Last contact" },
];

const DEFAULT_COLUMNS: ColumnKey[] = [
  "family",
  "phone",
  "children",
  "intake",
  "stage",
  "owner",
];

interface SavedViewRow {
  id: string;
  name: string;
  filtersJson: Record<string, string>;
  columnsJson: string[] | null;
}

interface FilterOptions {
  intakes: Array<{ id: string; name: string }>;
  sections: Array<{ id: string; name: string }>;
  owners: Array<{ id: string; name: string }>;
}

const STAGE_LABEL_MAP = Object.fromEntries(
  STAGE_OPTIONS.filter((s) => s.value).map((s) => [s.value, s.label])
);

export function FamiliesListClient({
  isFrontOffice = false,
  canCreateEnquiry = true,
  canManageMerges = false,
  canSeeDataRequests = false,
  initialDrill,
}: {
  isFrontOffice?: boolean;
  canCreateEnquiry?: boolean;
  canManageMerges?: boolean;
  /** The phone menu has no room for this page, so it gets a button here. */
  canSeeDataRequests?: boolean;
  initialDrill?: {
    q?: string;
    intakeId?: string;
    sectionId?: string;
    gradeId?: string;
    stage?: string;
    everStage?: string;
    week?: string;
    ownerId?: string;
    source?: string;
    lostReason?: string;
    responseStatus?: string;
    overdue?: boolean;
    capacity?: string;
  };
}) {
  const [q, setQ] = useState(initialDrill?.q ?? "");
  useEffect(() => {
    if (typeof initialDrill?.q === "string") {
      setQ(initialDrill.q);
    }
  }, [initialDrill?.q]);
  const [pendingMerges, setPendingMerges] = useState<
    Array<{
      id: string;
      sourceFamilyId: string;
      sourceFamilyName: string;
      targetFamilyId: string;
      targetFamilyName: string;
      reason: string;
      requestedByName: string;
    }>
  >([]);
  const [activeMergeReq, setActiveMergeReq] = useState<{
    id: string;
    sourceFamilyId: string;
    targetFamilyId: string;
  } | null>(null);
  const [decliningReqId, setDecliningReqId] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [declineBusy, setDeclineBusy] = useState(false);
  const [declineError, setDeclineError] = useState("");
  const [intakeId, setIntakeId] = useState(
    initialDrill?.intakeId && initialDrill.intakeId !== "all" ? initialDrill.intakeId : ""
  );
  const [sectionId, setSectionId] = useState(
    initialDrill?.sectionId && initialDrill.sectionId !== "all" ? initialDrill.sectionId : ""
  );
  const [gradeId, setGradeId] = useState(initialDrill?.gradeId ?? "");
  const [stage, setStage] = useState(initialDrill?.stage ?? "");
  const [everStage, setEverStage] = useState(initialDrill?.everStage ?? "");
  const [week, setWeek] = useState(initialDrill?.week ?? "");
  const [ownerId, setOwnerId] = useState(initialDrill?.ownerId ?? "");
  const [channel, setChannel] = useState(initialDrill?.source ?? "");
  const [flag, setFlag] = useState("");
  const [lostReason, setLostReason] = useState(initialDrill?.lostReason ?? "");
  const [responseStatus, setResponseStatus] = useState(initialDrill?.responseStatus ?? "");
  const [overdueOnly, setOverdueOnly] = useState(Boolean(initialDrill?.overdue));
  const [capacityState, setCapacityState] = useState(initialDrill?.capacity ?? "");

  const [columns, setColumns] = useState<ColumnKey[]>(DEFAULT_COLUMNS);
  const [showColumnPicker, setShowColumnPicker] = useState(false);

  const [families, setFamilies] = useState<FamilyListItem[]>([]);
  const [overdueTasks, setOverdueTasks] = useState<OverdueFollowUpTaskRow[] | null>(null);
  const [overdueChildCount, setOverdueChildCount] = useState<number>(0);
  const [filters, setFilters] = useState<FilterOptions>({
    intakes: [],
    sections: [],
    owners: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [savedViews, setSavedViews] = useState<SavedViewRow[]>([]);
  const [showSaveView, setShowSaveView] = useState(false);
  const [viewName, setViewName] = useState("");
  const [savingView, setSavingView] = useState(false);

  const loadFamilies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      if (q.trim()) sp.set("q", q.trim());
      if (intakeId) sp.set("intakeId", intakeId);
      if (sectionId) sp.set("sectionId", sectionId);
      if (gradeId) sp.set("gradeId", gradeId);
      if (stage) sp.set("stage", stage);
      if (everStage) sp.set("everStage", everStage);
      if (week) sp.set("week", week);
      if (ownerId) sp.set("ownerId", ownerId);
      if (channel) sp.set("source", channel);
      if (flag) sp.set("flag", flag);
      if (lostReason) sp.set("lostReason", lostReason);
      if (responseStatus) sp.set("responseStatus", responseStatus);
      if (overdueOnly) sp.set("overdue", "1");
      if (capacityState) sp.set("capacity", capacityState);

      const res = await fetch(`/api/families?${sp.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not load families.");
        return;
      }
      setFamilies(data.families ?? []);
      setOverdueTasks(data.overdueTasks ?? null);
      setOverdueChildCount(Number(data.overdueChildCount ?? 0));
      if (data.filters) setFilters(data.filters);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [
    q,
    intakeId,
    sectionId,
    gradeId,
    stage,
    everStage,
    week,
    ownerId,
    channel,
    flag,
    lostReason,
    responseStatus,
    overdueOnly,
    capacityState,
  ]);

  const loadViews = useCallback(async () => {
    try {
      const res = await fetch("/api/families/views");
      if (res.ok) {
        const data = await res.json();
        setSavedViews(data.views ?? []);
      }
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadFamilies();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadFamilies]);

  useEffect(() => {
    loadViews();
    if (canManageMerges) {
      fetch("/api/families/merges")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.pendingRequests) setPendingMerges(d.pendingRequests);
        })
        .catch(() => {});
    }
  }, [loadViews, canManageMerges]);

  function toggleColumn(key: ColumnKey) {
    setColumns((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev;
        return prev.filter((c) => c !== key);
      }
      return [...prev, key];
    });
  }

  function applySavedView(view: SavedViewRow) {
    const f = view.filtersJson ?? {};
    setQ(f.q ?? "");
    setIntakeId(f.intakeId ?? "");
    setSectionId(f.sectionId ?? "");
    setStage(f.stage ?? "");
    setOwnerId(f.ownerId ?? "");
    setChannel(f.channel ?? "");
    setFlag(f.flag ?? "");
    if (view.columnsJson && view.columnsJson.length > 0) {
      setColumns(view.columnsJson as ColumnKey[]);
    }
  }

  async function handleSaveView(e: React.FormEvent) {
    e.preventDefault();
    if (!viewName.trim()) return;
    setSavingView(true);
    try {
      const res = await fetch("/api/families/views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: viewName.trim(),
          filtersJson: { q, intakeId, sectionId, stage, ownerId, channel, flag },
          columnsJson: columns,
        }),
      });
      if (res.ok) {
        setViewName("");
        setShowSaveView(false);
        loadViews();
      }
    } finally {
      setSavingView(false);
    }
  }

  async function handleDeleteView(id: string) {
    await fetch(`/api/families/views?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    loadViews();
  }

  function clearAllFilters() {
    setQ("");
    setIntakeId("");
    setSectionId("");
    setStage("");
    setOwnerId("");
    setChannel("");
    setFlag("");
  }

  const hasFilters = Boolean(
    q || intakeId || sectionId || stage || ownerId || channel || flag
  );
  const visibleColumns = ALL_COLUMNS.filter(
    (c) =>
      columns.includes(c.key) &&
      !(isFrontOffice && c.key === "last_contact")
  );

  return (
    <div className="flex flex-col gap-5 max-w-[1200px]">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
            Families
          </h1>
          <p className="text-[14px] leading-[22px] text-[#777777] mt-1 mb-0">
            {isFrontOffice
              ? "Families you logged at reception. Opening a record is logged."
              : "One family, one record, one owner. Opening any record is logged."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canSeeDataRequests && (
            <Link
              href="/data-requests"
              className="md:hidden inline-flex items-center justify-center min-h-[44px] px-4 rounded-[8px] bg-white text-[#1D1D1F] hover:text-[#1D1D1F] hover:bg-[#F5F5F7] border border-[#D2D2DA] text-[14px] font-medium no-underline whitespace-nowrap"
            >
              Data requests
            </Link>
          )}
          {canManageMerges && (
            <Link
              href="/referral-codes"
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-[8px] bg-white text-[#1D1D1F] hover:text-[#1D1D1F] hover:bg-[#F5F5F7] border border-[#D2D2DA] text-[14px] font-medium no-underline whitespace-nowrap"
            >
              Referral codes
            </Link>
          )}
          {canCreateEnquiry && (
            <Link
              href="/new-enquiry"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-[8px] bg-[#7720E9] text-white hover:text-white hover:bg-[#6315CB] text-[14px] font-medium no-underline whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              New enquiry
            </Link>
          )}
        </div>
      </div>

      {/* Saved Views Strip */}
      <div className="flex flex-wrap items-center gap-2">
        {savedViews.map((v) => (
          <div
            key={v.id}
            className="inline-flex items-center rounded-[10px] border border-[#D2D2DA] bg-white overflow-hidden"
          >
            <button
              type="button"
              onClick={() => applySavedView(v)}
              className="min-h-[40px] px-3 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F3ECFD] cursor-pointer flex items-center gap-1.5"
            >
              <Bookmark className="w-3.5 h-3.5 text-[#7720E9]" aria-hidden="true" />
              {v.name}
            </button>
            <button
              type="button"
              onClick={() => handleDeleteView(v.id)}
              aria-label={`Delete view ${v.name}`}
              className="min-h-[40px] px-2 text-[#777777] hover:text-[#C4251D] hover:bg-[#FDECEA] cursor-pointer border-l border-[#E8E8ED]"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}

        <Button
          type="button"
          variant="secondary"
          className="!min-h-[40px] !text-[13px]"
          onClick={() => setShowSaveView((s) => !s)}
        >
          <Bookmark className="w-4 h-4" aria-hidden="true" />
          Save current view
        </Button>

        <Button
          type="button"
          variant="secondary"
          className="!min-h-[40px] !text-[13px] hidden sm:inline-flex"
          onClick={() => setShowColumnPicker((s) => !s)}
        >
          <Columns2 className="w-4 h-4" aria-hidden="true" />
          Columns ({visibleColumns.length})
        </Button>
      </div>

      {/* Save view inline form */}
      {showSaveView && (
        <Card className="!p-4">
          <form
            onSubmit={handleSaveView}
            className="flex flex-wrap items-end gap-3"
          >
            <div className="flex-1 min-w-[220px]">
              <label
                htmlFor="view-name"
                className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
              >
                Saved view name
              </label>
              <Input
                id="view-name"
                required
                value={viewName}
                onChange={(e) => setViewName(e.target.value)}
                placeholder="e.g. Term 2 Pre-school enquiries"
              />
            </div>
            <Button type="submit" disabled={savingView}>
              {savingView ? "Saving..." : "Save view"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowSaveView(false)}
            >
              Cancel
            </Button>
          </form>
        </Card>
      )}

      {/* Active Dashboard drill-down filter banner */}
      {(everStage ||
        week ||
        lostReason ||
        responseStatus ||
        overdueOnly ||
        capacityState ||
        gradeId ||
        stage === "open" ||
        stage === "taken" ||
        intakeId === "not_chosen" ||
        channel === "walk_in_or_open_day") && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#DEC8FA] bg-[#F3ECFD] px-4 py-2.5 text-[13px] text-[#4A1296]">
          <span>
            Showing report drill-down:{" "}
            <strong>
              {[
                intakeId === "not_chosen" ? "No intake chosen" : null,
                stage === "open" ? "Still open" : stage === "taken" ? "Accepted & enrolled" : null,
                everStage ? `Reached ${STAGE_LABEL_MAP[everStage] ?? everStage}` : null,
                week ? `Week of ${week}` : null,
                channel === "walk_in_or_open_day" ? "Walk-in or open day" : null,
                lostReason ? "Filtered by lost reason" : null,
                responseStatus === "due"
                  ? "All first replies due (answered on target and late)"
                  : null,
                overdueOnly ? "Overdue follow-ups" : null,
                capacityState === "tracked"
                  ? "Grades with places set"
                  : capacityState === "untracked"
                    ? "Grades with no places set"
                    : null,
                gradeId ? "Filtered by grade" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => {
              setIntakeId("");
              setSectionId("");
              setGradeId("");
              setStage("");
              setEverStage("");
              setWeek("");
              setOwnerId("");
              setChannel("");
              setLostReason("");
              setResponseStatus("");
              setOverdueOnly(false);
              setCapacityState("");
            }}
            className="min-h-[32px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
          >
            Clear report filter
          </button>
        </div>
      )}

      {/* Column picker */}
      {showColumnPicker && (
        <Card className="!p-4 hidden sm:block">
          <div className="text-[14px] font-semibold text-[#1D1D1F] mb-2">
            Choose table columns
          </div>
          <div className="flex flex-wrap gap-3">
            {ALL_COLUMNS.filter(
              (c) => !(isFrontOffice && c.key === "last_contact")
            ).map((col) => (
              <label
                key={col.key}
                className="inline-flex items-center gap-2 min-h-[38px] text-[13px] text-[#1D1D1F] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={columns.includes(col.key)}
                  onChange={() => toggleColumn(col.key)}
                  className="w-[18px] h-[18px] accent-[#7720E9]"
                />
                <span>{col.label}</span>
              </label>
            ))}
          </div>
        </Card>
      )}

      {/* Search & Filters */}
      <Card className="!p-5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search
              className="w-4 h-4 text-[#777777] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <Input
              aria-label="Search families"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name, phone, email, estate, child, intake or reference"
              className="!pl-10"
            />
          </div>

          <div className="md:col-span-2">
            <Select
              aria-label="Filter by intake"
              value={intakeId}
              onChange={(e) => setIntakeId(e.target.value)}
            >
              <option value="">All intakes</option>
              <option value="not_chosen">No intake chosen</option>
              {filters.intakes.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="md:col-span-2">
            <Select
              aria-label="Filter by section"
              value={sectionId}
              onChange={(e) => setSectionId(e.target.value)}
            >
              <option value="">All sections</option>
              {filters.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="md:col-span-3">
            <Select
              aria-label="Filter by stage"
              value={stage}
              onChange={(e) => setStage(e.target.value)}
            >
              {STAGE_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </div>

          {!isFrontOffice && (
            <>
              <div className="md:col-span-3">
                <Select
                  aria-label="Filter by owner"
                  value={ownerId}
                  onChange={(e) => setOwnerId(e.target.value)}
                >
                  <option value="">All owners</option>
                  <option value="unassigned">Unassigned</option>
                  {filters.owners.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="md:col-span-3">
                <Select
                  aria-label="Filter by source"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                >
                  {CHANNEL_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="md:col-span-3">
                <Select
                  aria-label="Filter by flag"
                  value={flag}
                  onChange={(e) => setFlag(e.target.value)}
                >
                  <option value="">All flags</option>
                  {FAMILY_FLAGS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </div>
            </>
          )}

          {hasFilters && (
            <div className="md:col-span-3 flex items-center">
              <Button type="button" variant="ghost" onClick={clearAllFilters}>
                Clear filters
              </Button>
            </div>
          )}
        </div>
      </Card>

      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-[10px] bg-[#FDECEA] text-[#C4251D] text-[13px]"
        >
          {error}
        </div>
      )}

      {activeMergeReq && (
        <FamilyMergeModal
          sourceFamilyId={activeMergeReq.sourceFamilyId}
          targetFamilyId={activeMergeReq.targetFamilyId}
          mergeRequestId={activeMergeReq.id}
          onClose={() => setActiveMergeReq(null)}
          onMerged={() => {
            setActiveMergeReq(null);
            setPendingMerges((prev) => prev.filter((r) => r.id !== activeMergeReq.id));
            void loadFamilies();
          }}
          onRequested={() => setActiveMergeReq(null)}
        />
      )}

      {canManageMerges && pendingMerges.length > 0 && !activeMergeReq && (
        <Card className="!p-4 border-[#C7D7F5] bg-[#EDF2FC]/60">
          <div className="text-[14px] font-semibold text-[#2457C5] mb-2">
            Pending merge requests ({pendingMerges.length})
          </div>
          {declineError && (
            <div className="mb-2 rounded-[6px] border border-[#C4251D] bg-[#FDECEA] px-3 py-1.5 text-[12px] text-[#C4251D]">
              {declineError}
            </div>
          )}
          <div className="flex flex-col gap-3">
            {pendingMerges.map((req) => (
              <div key={req.id} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="text-[#1D1D1F]">
                    <strong>{req.sourceFamilyName}</strong> →{" "}
                    <strong>{req.targetFamilyName}</strong> ({req.requestedByName}: {req.reason})
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setActiveMergeReq({
                          id: req.id,
                          sourceFamilyId: req.sourceFamilyId,
                          targetFamilyId: req.targetFamilyId,
                        })
                      }
                    >
                      Compare &amp; merge
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setDeclineError("");
                        setDeclineReason("");
                        setDecliningReqId(decliningReqId === req.id ? null : req.id);
                      }}
                    >
                      Decline
                    </Button>
                  </div>
                </div>
                {decliningReqId === req.id && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setDeclineError("");
                      if (declineReason.trim().length < 3) {
                        setDeclineError("Enter a short reason for declining.");
                        return;
                      }
                      setDeclineBusy(true);
                      try {
                        const res = await fetch(
                          `/api/families/merges/requests/${req.id}/decline`,
                          {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ reason: declineReason.trim() }),
                          }
                        );
                        const body = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          setDeclineError(body.error ?? "Could not decline request.");
                          return;
                        }
                        setPendingMerges((prev) => prev.filter((r) => r.id !== req.id));
                        setDecliningReqId(null);
                        setDeclineReason("");
                      } finally {
                        setDeclineBusy(false);
                      }
                    }}
                    className="flex flex-wrap items-center gap-2 bg-white rounded-[8px] border border-[#E8E8ED] p-2.5"
                  >
                    <Input
                      aria-label="Reason for declining merge request"
                      value={declineReason}
                      onChange={(e) => setDeclineReason(e.target.value)}
                      placeholder="Reason for declining (e.g. Different families sharing a phone)"
                      className="flex-1 min-w-[220px]"
                    />
                    <Button type="submit" disabled={declineBusy}>
                      {declineBusy ? "Declining..." : "Confirm decline"}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setDecliningReqId(null)}
                    >
                      Cancel
                    </Button>
                  </form>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Overdue tasks breakdown when drilling down from Dashboard overdue figure (Item 3) */}
      {overdueOnly && overdueTasks && (
        <Card className="!p-5 border-[#F3C4C0] bg-[#FFFFFF]">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="m-0 text-[16px] leading-[22px] font-semibold text-[#C4251D]">
                {overdueTasks.length} overdue{" "}
                {overdueTasks.length === 1 ? "follow-up" : "follow-ups"} for{" "}
                {overdueChildCount} {overdueChildCount === 1 ? "child" : "children"}
              </h2>
              <p className="m-0 mt-0.5 text-[12px] text-[#777777]">
                Oldest due date first. Each row is one open overdue task.
              </p>
            </div>
          </div>
          {overdueTasks.length === 0 ? (
            <p className="m-0 text-[13px] text-[#777777]">No overdue follow-ups match these filters.</p>
          ) : (
            <ul className="m-0 p-0 list-none divide-y divide-[#E8E8ED]">
              {overdueTasks.map((t) => (
                <li
                  key={t.taskId}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px]"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/families/${t.familyId}`}
                      className="font-semibold text-[#7720E9] hover:underline"
                    >
                      {t.guardianName}
                    </Link>{" "}
                    <span className="text-[#777777]">
                      for {t.childName} ({t.reference}) · {t.ownerName}
                    </span>
                    <div className="text-[#1D1D1F]">{t.title}</div>
                  </div>
                  <span className="text-[12px] font-medium text-[#C4251D] bg-[#FDECEA] px-2.5 py-0.5 rounded-[6px] whitespace-nowrap">
                    Due {formatDateTimeNairobi(t.dueAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Results */}
      <Card className="!p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="text-[13px] text-[#777777]">
            {loading ? (
              "Loading families..."
            ) : (
              (() => {
                const totalApps = families.reduce((sum, f) => sum + f.children.length, 0);
                return `${totalApps} ${totalApps === 1 ? "enquiry" : "enquiries"} in ${families.length} ${families.length === 1 ? "family" : "families"}`;
              })()
            )}
          </div>
        </div>

        {loading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : families.length === 0 ? (
          <div className="py-10 text-center text-[14px] text-[#777777]">
            {hasFilters
              ? "No families match those filters."
              : "No families recorded yet. Use New enquiry to add the first one."}
          </div>
        ) : (
          <>
            {/* Mobile stacked cards (<640px) */}
            <div className="sm:hidden flex flex-col gap-3">
              {families.map((fam) => (
                <Link
                  key={fam.id}
                  href={`/families/${fam.id}`}
                  className="block p-4 rounded-[10px] border border-[#E8E8ED] bg-white no-underline hover:border-[#7720E9]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-[15px] font-semibold text-[#1D1D1F]">
                      {fam.displayName}
                    </div>
                    <div className="flex flex-wrap justify-end gap-1">
                      {fam.hasPossibleMatch && (
                        <StatusPill tone="due_soon" label="Possible match" showIcon={false} />
                      )}
                      {fam.children[0] && (
                        <StatusPill
                          tone={fam.children[0].isPartFinished ? "due_soon" : "on_track"}
                          label={
                            fam.children[0].isPartFinished
                              ? "New · Part finished"
                              : STAGE_LABEL_MAP[fam.children[0].stage] ??
                                fam.children[0].stage
                          }
                          showIcon={false}
                        />
                      )}
                    </div>
                  </div>
                  <div className="text-[13px] text-[#777777] mt-1">
                    {fam.primaryGuardianName} ·{" "}
                    {formatPhoneDisplay(fam.primaryPhone)}
                  </div>
                  {fam.children.length > 0 && (
                    <div className="text-[13px] text-[#1D1D1F] mt-1.5">
                      {fam.children
                        .map((c) => `${c.childName} (${c.gradeName}, ${c.intakeName})`)
                        .join(" · ")}
                    </div>
                  )}
                  <div className="text-[12px] text-[#777777] mt-1.5">
                    Owner: {fam.ownerName}
                    {fam.estate ? ` · ${fam.estate}` : ""}
                  </div>
                  {fam.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      <FlagPills labels={fam.flags} />
                    </div>
                  )}
                </Link>
              ))}
            </div>

            {/* Desktop table (>=640px) */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[#E8E8ED] text-[12px] text-[#777777]">
                    {visibleColumns.map((col) => (
                      <th key={col.key} className="py-2.5 pr-4 font-medium">
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {families.map((fam) => (
                    <tr
                      key={fam.id}
                      className="border-b border-[#E8E8ED] last:border-b-0 hover:bg-[#F5F5F7]/70"
                    >
                      {visibleColumns.map((col) => {
                        switch (col.key) {
                          case "family":
                            return (
                              <td key={col.key} className="py-3 pr-4">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Link
                                    href={`/families/${fam.id}`}
                                    className="text-[14px] font-semibold text-[#7720E9] hover:text-[#2457C5] no-underline"
                                  >
                                    {fam.displayName}
                                  </Link>
                                  {fam.hasPossibleMatch && (
                                    <StatusPill
                                      tone="due_soon"
                                      label="Possible match"
                                      showIcon={false}
                                    />
                                  )}
                                </div>
                                <div className="text-[12px] text-[#777777]">
                                  {fam.primaryGuardianName}
                                </div>
                                {fam.flags.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                                    <FlagPills labels={fam.flags} />
                                  </div>
                                )}
                              </td>
                            );
                          case "phone":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#1D1D1F] whitespace-nowrap"
                              >
                                {formatPhoneDisplay(fam.primaryPhone)}
                              </td>
                            );
                          case "estate":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#777777]"
                              >
                                {fam.estate ?? "—"}
                              </td>
                            );
                          case "children":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#1D1D1F]"
                              >
                                {fam.children.length === 0
                                  ? "—"
                                  : fam.children.map((c) => (
                                      <div key={c.reference} className="flex flex-wrap items-center gap-1.5">
                                        <span className="font-medium">
                                          {c.childName}
                                        </span>{" "}
                                        <span className="text-[#777777]">
                                          ({c.gradeName})
                                        </span>
                                        {responseStatus === "due" &&
                                          c.responseTargetMissed !== null &&
                                          c.responseTargetMissed !== undefined && (
                                            <StatusPill
                                              tone={c.responseTargetMissed ? "overdue" : "done"}
                                              label={c.responseTargetMissed ? "Late" : "On target"}
                                              showIcon={false}
                                            />
                                          )}
                                      </div>
                                    ))}
                              </td>
                            );
                          case "intake":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#777777] whitespace-nowrap"
                              >
                                {Array.from(
                                  new Set(fam.children.map((c) => c.intakeName))
                                ).join(", ") || "—"}
                              </td>
                            );
                          case "stage":
                            return (
                              <td key={col.key} className="py-3 pr-4">
                                <div className="flex flex-wrap gap-1.5">
                                  {fam.children.map((c) => (
                                    <StatusPill
                                      key={c.reference}
                                      tone={
                                        c.isPartFinished
                                          ? "due_soon"
                                          : c.stage === "enrolled"
                                            ? "done"
                                            : c.stage === "lost"
                                              ? "overdue"
                                              : "on_track"
                                      }
                                      label={
                                        c.isPartFinished
                                          ? "New · Part finished"
                                          : STAGE_LABEL_MAP[c.stage] ?? c.stage
                                      }
                                      showIcon={false}
                                    />
                                  ))}
                                </div>
                              </td>
                            );
                          case "source":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#777777]"
                              >
                                {fam.firstSourceLabel ?? "—"}
                              </td>
                            );
                          case "owner":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[13px] text-[#1D1D1F] whitespace-nowrap"
                              >
                                {fam.ownerName}
                              </td>
                            );
                          case "last_contact":
                            return (
                              <td
                                key={col.key}
                                className="py-3 pr-4 text-[12px] text-[#777777] whitespace-nowrap"
                              >
                                {fam.lastActivityAt
                                  ? formatDateNairobi(fam.lastActivityAt)
                                  : "—"}
                              </td>
                            );
                        }
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
