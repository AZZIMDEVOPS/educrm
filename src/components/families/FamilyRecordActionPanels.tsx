"use client";

import React, { useEffect, useState } from "react";
import { Button, Card, Input, Select } from "@/components/ui/primitives";
import { formatDateTimeNairobi, formatPhoneDisplay } from "@/lib/format";
import { VISIT_TYPE_LABELS, VISIT_TYPES, type VisitType } from "@/lib/visits";
import {
  EMPTY_VISIT_TIME,
  VisitTimeFields,
  visitTimeError,
  visitTimePayload,
  type VisitTimeValue,
} from "@/components/visits/VisitTimeFields";
import type { VisitItemView } from "./ChildVisitsAssessmentsSection";

export type TopActionPanel =
  | null
  | { kind: "book-visit"; applicationId: string; childName: string }
  | { kind: "reschedule-visit"; visit: VisitItemView; childName: string }
  | { kind: "cancel-visit"; visit: VisitItemView; childName: string }
  | { kind: "record-assessment"; applicationId: string; childName: string }
  | { kind: "find-merge" };

const DEFAULT_AREAS = [
  { name: "Literacy", score: "" },
  { name: "Numeracy", score: "" },
  { name: "Readiness", score: "" },
];

export function FamilyRecordActionPanels({
  familyId,
  panel,
  activeStaff,
  onClose,
  onSuccess,
  onPickMergeTarget,
}: {
  familyId: string;
  panel: TopActionPanel;
  activeStaff: Array<{ id: string; name: string; role: string }>;
  onClose: () => void;
  onSuccess: (message: string) => Promise<void>;
  onPickMergeTarget: (targetFamilyId: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Visit state
  const [visitType, setVisitType] = useState<VisitType>("tour");
  const [visitTime, setVisitTime] = useState<VisitTimeValue>(EMPTY_VISIT_TIME);
  const [visitNotes, setVisitNotes] = useState("");
  const [cancelReason, setCancelReason] = useState("");

  // Assessment state (recommendation starts empty; never invents scores)
  const [areas, setAreas] = useState<Array<{ name: string; score: string }>>(DEFAULT_AREAS);
  const [scoreSummary, setScoreSummary] = useState("");
  const [assessorId, setAssessorId] = useState("");
  const [recommendation, setRecommendation] = useState("");
  const [comments, setComments] = useState("");

  // Search-to-merge state
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; displayName: string; primaryGuardianName: string; primaryPhone: string }>
  >([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    setError("");
    setBusy(false);
    setVisitTime(EMPTY_VISIT_TIME);
    setVisitNotes("");
    setCancelReason("");
    setAreas(DEFAULT_AREAS);
    setScoreSummary("");
    setRecommendation("");
    setComments("");
    setSearchQ("");
    setSearchResults([]);
  }, [panel]);

  useEffect(() => {
    if (panel?.kind !== "find-merge") return;
    const trimmed = searchQ.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/families?q=${encodeURIComponent(trimmed)}`);
        if (res.ok) {
          const data = await res.json();
          const list = (data.families ?? []).filter(
            (f: { id: string }) => f.id !== familyId
          );
          setSearchResults(list.slice(0, 10));
        }
      } finally {
        setSearching(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [panel, searchQ, familyId]);

  if (!panel) return null;

  if (panel.kind === "book-visit") {
    return (
      <Card className="!p-5 md:!p-6 border-[#2457C5]">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0 mb-3">
          Book a visit for {panel.childName}
        </h2>
        {error && (
          <div className="mb-3 rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
            {error}
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            const timeError = visitTimeError(visitTime);
            if (timeError) {
              setError(timeError);
              return;
            }
            setBusy(true);
            try {
              const res = await fetch(`/api/families/${familyId}/visits`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  applicationId: panel.applicationId,
                  type: visitType,
                  ...visitTimePayload(visitTime),
                  notes: visitNotes.trim() || undefined,
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                setError(data.error ?? "Could not book visit.");
                return;
              }
              await onSuccess(["Visit booked.", data.notice].filter(Boolean).join(" "));
            } finally {
              setBusy(false);
            }
          }}
          className="flex flex-col gap-4"
        >
          <div className="sm:max-w-[320px]">
            <label htmlFor="top-visit-type" className="block text-[14px] font-medium mb-1.5">
              Visit type
            </label>
            <Select
              id="top-visit-type"
              value={visitType}
              onChange={(e) => setVisitType(e.target.value as VisitType)}
            >
              {VISIT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {VISIT_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </div>

          <VisitTimeFields
            type={visitType}
            familyId={familyId}
            staff={activeStaff}
            value={visitTime}
            onChange={setVisitTime}
          />

          <div>
            <label htmlFor="top-visit-notes" className="block text-[14px] font-medium mb-1.5">
              Notes <span className="text-[#777777] font-normal">optional</span>
            </label>
            <Input
              id="top-visit-notes"
              value={visitNotes}
              onChange={(e) => setVisitNotes(e.target.value)}
              placeholder="e.g. Meet at main reception"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Book visit"}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>
    );
  }

  if (panel.kind === "reschedule-visit") {
    return (
      <Card className="!p-5 md:!p-6 border-[#2457C5]">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0 mb-1">
          Reschedule visit for {panel.childName}
        </h2>
        <p className="text-[13px] text-[#777777] mt-0 mb-4">
          Current time: {formatDateTimeNairobi(panel.visit.startsAt)}
        </p>
        {error && (
          <div className="mb-3 rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
            {error}
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            const timeError = visitTimeError(visitTime);
            if (timeError) {
              setError(timeError);
              return;
            }
            setBusy(true);
            try {
              const res = await fetch(`/api/visits/${panel.visit.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  status: "rescheduled",
                  ...visitTimePayload(visitTime),
                  notes: visitNotes.trim() || undefined,
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                setError(data.error ?? "Could not reschedule visit.");
                return;
              }
              await onSuccess(["Visit rescheduled.", data.notice].filter(Boolean).join(" "));
            } finally {
              setBusy(false);
            }
          }}
          className="flex flex-col gap-4"
        >
          <VisitTimeFields
            type={panel.visit.type as VisitType}
            familyId={familyId}
            staff={activeStaff}
            rescheduling={{ slotId: panel.visit.slotId, hostName: panel.visit.hostName }}
            value={visitTime}
            onChange={setVisitTime}
          />
          <div>
            <label htmlFor="resched-notes" className="block text-[14px] font-medium mb-1.5">
              Note <span className="text-[#777777] font-normal">optional</span>
            </label>
            <Input
              id="resched-notes"
              value={visitNotes}
              onChange={(e) => setVisitNotes(e.target.value)}
              placeholder="e.g. Parent asked to move to Friday morning"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save new time"}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>
    );
  }

  if (panel.kind === "cancel-visit") {
    return (
      <Card className="!p-5 md:!p-6 border-[#C4251D]">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#C4251D] m-0 mb-1">
          Cancel visit for {panel.childName}
        </h2>
        <p className="text-[13px] text-[#777777] mt-0 mb-4">
          Scheduled for {formatDateTimeNairobi(panel.visit.startsAt)}
        </p>
        {error && (
          <div className="mb-3 rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
            {error}
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            if (!cancelReason.trim()) {
              setError("Enter a reason for cancelling this visit.");
              return;
            }
            setBusy(true);
            try {
              const res = await fetch(`/api/visits/${panel.visit.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  status: "cancelled",
                  notes: cancelReason.trim(),
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                setError(data.error ?? "Could not cancel visit.");
                return;
              }
              await onSuccess("Visit cancelled.");
            } finally {
              setBusy(false);
            }
          }}
          className="flex flex-col gap-4"
        >
          <div>
            <label htmlFor="cancel-visit-reason" className="block text-[14px] font-medium mb-1.5">
              Reason for cancelling
            </label>
            <Input
              id="cancel-visit-reason"
              required
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="e.g. Family travelling out of Nairobi"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Cancelling..." : "Confirm cancel visit"}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Keep visit
            </Button>
          </div>
        </form>
      </Card>
    );
  }

  if (panel.kind === "record-assessment") {
    return (
      <Card className="!p-5 md:!p-6 border-[#2457C5]">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0 mb-1">
          Record assessment result for {panel.childName}
        </h2>
        <p className="text-[13px] text-[#777777] mt-0 mb-4">
          Do not enter health or disciplinary information.
        </p>
        {error && (
          <div className="mb-3 rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
            {error}
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            if (!recommendation) {
              setError("Choose a recommendation.");
              return;
            }
            const areasObj: Record<string, string> = {};
            for (const row of areas) {
              const k = row.name.trim();
              const v = row.score.trim();
              if (k && v) areasObj[k] = v;
            }
            if (Object.keys(areasObj).length === 0 && !scoreSummary.trim()) {
              setError("Enter at least one area score or an overall summary.");
              return;
            }
            setBusy(true);
            try {
              const res = await fetch(`/api/families/${familyId}/assessments`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  applicationId: panel.applicationId,
                  areas: areasObj,
                  scoreSummary: scoreSummary.trim() || undefined,
                  assessorId: assessorId || undefined,
                  comments: comments.trim() || undefined,
                  recommendation,
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                setError(data.error ?? "Could not record assessment.");
                return;
              }
              await onSuccess("Assessment result saved.");
            } finally {
              setBusy(false);
            }
          }}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-2">
            <span className="text-[14px] font-medium text-[#1D1D1F]">Assessment areas</span>
            {areas.map((row, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-center"
              >
                <Input
                  aria-label={`Area ${idx + 1} name`}
                  value={row.name}
                  onChange={(e) =>
                    setAreas((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                    )
                  }
                  placeholder="Area name (e.g. Literacy)"
                />
                <Input
                  aria-label={`Area ${idx + 1} score`}
                  value={row.score}
                  onChange={(e) =>
                    setAreas((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, score: e.target.value } : r))
                    )
                  }
                  placeholder="Score or grade"
                />
                <button
                  type="button"
                  onClick={() => setAreas((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-[13px] text-[#C4251D] hover:underline bg-transparent border-0 px-2 py-1 cursor-pointer text-left sm:text-center"
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setAreas((prev) => [...prev, { name: "", score: "" }])}
              className="self-start text-[13px] font-medium text-[#2457C5] hover:underline bg-transparent border-0 p-0 cursor-pointer"
            >
              + Add area
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="top-assess-rec" className="block text-[14px] font-medium mb-1.5">
                Recommendation
              </label>
              <Select
                id="top-assess-rec"
                required
                value={recommendation}
                onChange={(e) => setRecommendation(e.target.value)}
              >
                <option value="">Choose a recommendation</option>
                <option value="admit">Admit</option>
                <option value="admit_with_support">Admit with support</option>
                <option value="not_admitted">Not admitted</option>
              </Select>
            </div>
            <div>
              <label htmlFor="top-assess-score" className="block text-[14px] font-medium mb-1.5">
                Overall score or summary <span className="text-[#777777] font-normal">optional</span>
              </label>
              <Input
                id="top-assess-score"
                value={scoreSummary}
                onChange={(e) => setScoreSummary(e.target.value)}
                placeholder="e.g. 78% — confident reader"
              />
            </div>
            <div>
              <label htmlFor="top-assess-staff" className="block text-[14px] font-medium mb-1.5">
                Assessor
              </label>
              <Select
                id="top-assess-staff"
                value={assessorId}
                onChange={(e) => setAssessorId(e.target.value)}
              >
                <option value="">Myself</option>
                {activeStaff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div>
            <label htmlFor="top-assess-comments" className="block text-[14px] font-medium mb-1.5">
              Assessor comments <span className="text-[#777777] font-normal">optional</span>
            </label>
            <textarea
              id="top-assess-comments"
              rows={3}
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]"
              placeholder="Academic readiness notes only — no health or disciplinary details"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving..." : "Save assessment"}
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </Card>
    );
  }

  // panel.kind === "find-merge"
  return (
    <Card className="!p-5 md:!p-6 border-[#2457C5]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
          Compare with another family
        </h2>
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
      <div>
        <label htmlFor="find-merge-search" className="block text-[14px] font-medium mb-1.5">
          Search by family name, guardian, phone, email, child, or reference
        </label>
        <Input
          id="find-merge-search"
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          placeholder="Type at least 2 characters..."
        />
      </div>
      {searching && <p className="text-[13px] text-[#777777] mt-3 mb-0">Searching...</p>}
      {!searching && searchQ.trim().length >= 2 && searchResults.length === 0 && (
        <p className="text-[13px] text-[#777777] mt-3 mb-0">No matching active families found.</p>
      )}
      {searchResults.length > 0 && (
        <div className="mt-3 divide-y divide-[#E8E8ED] border border-[#E8E8ED] rounded-[8px]">
          {searchResults.map((f) => (
            <div
              key={f.id}
              className="p-3 flex flex-wrap items-center justify-between gap-2 text-[13px]"
            >
              <div>
                <strong className="text-[#1D1D1F]">{f.displayName}</strong>{" "}
                <span className="text-[#777777]">
                  · {f.primaryGuardianName} · {formatPhoneDisplay(f.primaryPhone)}
                </span>
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => onPickMergeTarget(f.id)}
              >
                Compare side by side
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
