"use client";

import React, { useState } from "react";
import { StatusPill } from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";

export interface VisitItemView {
  id: string;
  type: string;
  startsAt: string;
  endsAt: string;
  slotId: string | null;
  hostName: string;
  status: string;
  notes: string | null;
}

export interface AssessmentItemView {
  id: string;
  visitId: string | null;
  areas: Record<string, string | number>;
  scoreSummary: string | null;
  assessorName: string;
  comments: string | null;
  recommendation: string;
  createdAt: string;
}

const VISIT_LABELS: Record<string, string> = {
  tour: "Campus tour",
  meeting: "Admissions meeting",
  assessment: "Child assessment",
};

const REC_LABELS: Record<string, { label: string; tone: "done" | "due_soon" | "overdue" }> = {
  admit: { label: "Admit", tone: "done" },
  admit_with_support: { label: "Admit with support", tone: "due_soon" },
  not_admitted: { label: "Not admitted", tone: "overdue" },
};

export function ChildVisitsAssessmentsSection({
  applicationId,
  childName,
  visits,
  assessments,
  canManage,
  onOpenBookVisit,
  onOpenRescheduleVisit,
  onOpenCancelVisit,
  onOpenRecordAssessment,
  onUpdated,
}: {
  applicationId: string;
  childName: string;
  visits: VisitItemView[];
  assessments: AssessmentItemView[];
  canManage: boolean;
  onOpenBookVisit: (applicationId: string, childName: string) => void;
  onOpenRescheduleVisit: (visit: VisitItemView, childName: string) => void;
  onOpenCancelVisit: (visit: VisitItemView, childName: string) => void;
  onOpenRecordAssessment: (applicationId: string, childName: string) => void;
  onUpdated: () => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const handleQuickStatus = async (visitId: string, status: "attended" | "no_show") => {
    setError("");
    setBusyId(visitId);
    try {
      const res = await fetch(`/api/visits/${visitId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not update visit status.");
        return;
      }
      await onUpdated();
    } catch {
      setError("Network error while updating visit.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-4 pt-3 border-t border-[#E8E8ED] flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold uppercase tracking-wide text-[#777777]">
          Visits &amp; assessments
        </span>
        {canManage && (
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => onOpenBookVisit(applicationId, childName)}
              className="text-[12px] font-medium text-[#7720E9] hover:underline bg-transparent border-0 p-0 cursor-pointer"
            >
              + Book visit
            </button>
            <button
              type="button"
              onClick={() => onOpenRecordAssessment(applicationId, childName)}
              className="text-[12px] font-medium text-[#7720E9] hover:underline bg-transparent border-0 p-0 cursor-pointer"
            >
              + Record assessment
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-[6px] border border-[#C4251D] bg-[#FDECEA] px-2.5 py-1.5 text-[12px] text-[#C4251D]">
          {error}
        </div>
      )}

      {visits.length > 0 && (
        <div className="flex flex-col gap-2">
          {visits.map((v) => {
            const hasStarted = new Date() >= new Date(v.startsAt);
            const pillTone =
              v.status === "attended"
                ? "done"
                : v.status === "no_show" || v.status === "cancelled"
                  ? "overdue"
                  : "on_track";
            return (
              <div
                key={v.id}
                className="rounded-[8px] border border-[#E8E8ED] p-2.5 text-[12px] flex flex-col gap-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-[#1D1D1F]">
                    {VISIT_LABELS[v.type] ?? v.type}
                  </strong>
                  <StatusPill
                    tone={pillTone}
                    label={
                      v.status === "no_show"
                        ? "No-show"
                        : v.status.charAt(0).toUpperCase() + v.status.slice(1)
                    }
                    showIcon={false}
                  />
                </div>
                <div className="text-[#777777]">
                  {formatDateTimeNairobi(v.startsAt)} · Host: {v.hostName}
                </div>
                {v.notes && <div className="text-[#1D1D1F]">{v.notes}</div>}

                {canManage && (v.status === "booked" || v.status === "rescheduled") && (
                  <div className="flex flex-wrap gap-2.5 mt-1">
                    <button
                      type="button"
                      disabled={busyId === v.id || !hasStarted}
                      title={!hasStarted ? "Available once the visit start time is reached" : undefined}
                      onClick={() => void handleQuickStatus(v.id, "attended")}
                      className="text-[12px] font-medium text-[#17613F] disabled:opacity-40 bg-transparent border-0 p-0 cursor-pointer disabled:cursor-not-allowed"
                    >
                      Mark attended
                    </button>
                    <button
                      type="button"
                      disabled={busyId === v.id || !hasStarted}
                      title={!hasStarted ? "Available once the visit start time is reached" : undefined}
                      onClick={() => void handleQuickStatus(v.id, "no_show")}
                      className="text-[12px] font-medium text-[#C4251D] disabled:opacity-40 bg-transparent border-0 p-0 cursor-pointer disabled:cursor-not-allowed"
                    >
                      No-show
                    </button>
                    <button
                      type="button"
                      disabled={busyId === v.id}
                      onClick={() => onOpenRescheduleVisit(v, childName)}
                      className="text-[12px] font-medium text-[#7720E9] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    >
                      Reschedule
                    </button>
                    <button
                      type="button"
                      disabled={busyId === v.id}
                      onClick={() => onOpenCancelVisit(v, childName)}
                      className="text-[12px] font-medium text-[#C4251D] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    >
                      Cancel visit
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {assessments.length > 0 && (
        <div className="flex flex-col gap-2">
          {assessments.map((ar) => {
            const rec = REC_LABELS[ar.recommendation] ?? {
              label: ar.recommendation,
              tone: "on_track" as const,
            };
            const areaEntries = Object.entries(ar.areas ?? {});
            return (
              <div
                key={ar.id}
                className="rounded-[8px] border border-[#E8E8ED] bg-[#F5F5F7]/60 p-2.5 text-[12px] flex flex-col gap-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-[#1D1D1F]">Assessment result</strong>
                  <StatusPill tone={rec.tone} label={rec.label} showIcon={false} />
                </div>
                {ar.scoreSummary && (
                  <div className="text-[#1D1D1F] font-medium">{ar.scoreSummary}</div>
                )}
                {areaEntries.length > 0 && (
                  <div className="text-[#777777]">
                    {areaEntries.map(([k, v]) => `${k}: ${v}`).join(" · ")}
                  </div>
                )}
                {ar.comments && <div className="text-[#1D1D1F]">{ar.comments}</div>}
                <div className="text-[11px] text-[#777777]">
                  Assessor: {ar.assessorName} · {formatDateTimeNairobi(ar.createdAt)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
