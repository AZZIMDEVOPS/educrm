"use client";

import { useEffect, useState } from "react";

interface SequenceOption {
  id: string;
  name: string;
  description: string | null;
  category: "service" | "marketing";
  validStages: string[];
  stepsJson: Array<{
    stepOrder: number;
    templateSlug: string;
    delayWorkingDays: number;
  }>;
  approvalStatus: "awaiting_approval" | "approved";
  isActive: boolean;
}

interface GuardianOption {
  id: string;
  name: string;
  email: string | null;
  isPrimary: boolean;
  preferredLanguage: string;
  optedOutAll: boolean;
}

interface PreviewStep {
  stepOrder: number;
  delayWorkingDays: number;
  totalWorkingDays: number;
  expectedDate: string;
  templateSlug: string;
  templateFound: boolean;
  subject: string;
  body: string;
  missingLanguageNote: string | null;
}

interface SequencePreviewResponse {
  eligible: boolean;
  ineligibleReason: string | null;
  missingChildName?: boolean;
  missingGrade?: boolean;
  sequence: {
    id: string;
    name: string;
    category: "service" | "marketing";
    version: number;
    approvalStatus: "awaiting_approval" | "approved";
    isActive: boolean;
  };
  guardianName: string;
  guardianEmail: string | null;
  language: "en" | "sw";
  steps: PreviewStep[];
}

function formatShortNairobiDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-KE", {
      timeZone: "Africa/Nairobi",
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  } catch {
    return iso;
  }
}

export function StartSequenceModal({
  familyId,
  applicationId,
  childName,
  guardians,
  onClose,
  onStarted,
}: {
  familyId: string;
  applicationId: string;
  childName: string;
  guardians: GuardianOption[];
  onClose: () => void;
  onStarted: () => Promise<void> | void;
}) {
  const defaultGuardian =
    guardians.find((g) => g.isPrimary) ?? guardians[0] ?? null;
  const [sequences, setSequences] = useState<SequenceOption[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [sequenceId, setSequenceId] = useState<string>("");
  const [guardianId, setGuardianId] = useState<string>(defaultGuardian?.id ?? "");
  const [preview, setPreview] = useState<SequencePreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingList(true);
    fetch("/api/sequences?activeOnly=1")
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        const rows: SequenceOption[] = Array.isArray(json.sequences)
          ? json.sequences
          : [];
        setSequences(rows);
        if (rows.length > 0) {
          setSequenceId(rows[0].id);
        }
      })
      .catch(() => {
        if (active) setError("Could not load available follow-up sequences.");
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!sequenceId || !guardianId) {
      setPreview(null);
      return;
    }
    let active = true;
    setLoadingPreview(true);
    setError(null);
    fetch(`/api/families/${familyId}/sequences`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "preview",
        applicationId,
        sequenceId,
        guardianId,
      }),
    })
      .then(async (r) => {
        const json = await r.json();
        if (!active) return;
        if (!r.ok) {
          setError(json.error ?? "Could not preview follow-up sequence.");
          setPreview(null);
          return;
        }
        setPreview(json as SequencePreviewResponse);
      })
      .catch(() => {
        if (active) setError("Network error loading preview.");
      })
      .finally(() => {
        if (active) setLoadingPreview(false);
      });
    return () => {
      active = false;
    };
  }, [familyId, applicationId, sequenceId, guardianId]);

  async function handleStart() {
    if (!sequenceId || !guardianId) return;
    setStarting(true);
    setError(null);
    try {
      const res = await fetch(`/api/families/${familyId}/sequences`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          applicationId,
          sequenceId,
          guardianId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not start follow-up sequence.");
        return;
      }
      await onStarted();
      onClose();
    } catch {
      setError("Network error starting sequence.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="start-sequence-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-3 pb-20 sm:p-4"
    >
      <div className="w-full max-w-[600px] max-h-[80vh] sm:max-h-[90vh] overflow-y-auto rounded-[14px] border border-[#E8E8ED] bg-white p-4 sm:p-6 shadow-xl flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="start-sequence-title"
              className="m-0 text-[18px] leading-[24px] font-semibold text-[#1D1D1F]"
            >
              Start follow-up sequence
            </h2>
            <p className="m-0 mt-1 text-[13px] text-[#777777]">
              For <strong>{childName}</strong>. Every step creates a draft in Messages to
              release — nothing sends automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] cursor-pointer shrink-0"
          >
            Close
          </button>
        </div>

        {loadingList ? (
          <p className="m-0 text-[13px] text-[#777777]">Loading sequences...</p>
        ) : sequences.length === 0 ? (
          <div className="rounded-[10px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 text-[13px] text-[#777777]">
            No follow-up sequences are switched on yet. An administrator or Head of
            Admissions can switch one on in Settings.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                Follow-up sequence
                <select
                  value={sequenceId}
                  onChange={(e) => setSequenceId(e.target.value)}
                  className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  {sequences.map((s) => {
                    const count = (s.stepsJson ?? []).length;
                    return (
                      <option key={s.id} value={s.id}>
                        {s.name} ({count} {count === 1 ? "step" : "steps"} · {s.category})
                      </option>
                    );
                  })}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                Guardian to email
                <select
                  value={guardianId}
                  onChange={(e) => setGuardianId(e.target.value)}
                  className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  {guardians.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                      {g.isPrimary ? " (Main)" : ""}
                      {g.email ? ` · ${g.email}` : " · No email"}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]"
              >
                {error}
              </div>
            )}

            {loadingPreview ? (
              <p className="m-0 text-[13px] text-[#777777]">Checking eligibility and wording...</p>
            ) : preview ? (
              <div className="flex flex-col gap-3">
                {!preview.eligible && (
                  <div
                    role="alert"
                    className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2.5 text-[13px] text-[#C4251D]"
                  >
                    <strong>Cannot start:</strong> {preview.ineligibleReason}
                  </div>
                )}

                {preview.sequence.approvalStatus !== "approved" && (
                  <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5]">
                    This sequence is awaiting school approval. In test outbox mode you can
                    test it; live sending will require school approval.
                  </div>
                )}

                {preview.missingChildName && (
                  <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5]">
                    The child&apos;s name is missing. Add it with Edit child, or fill it in on
                    each draft before releasing.
                  </div>
                )}

                {preview.missingGrade && (
                  <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5]">
                    The child&apos;s grade is missing. Add it with Edit child, or fill it in on
                    each draft before releasing.
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <div className="text-[12px] font-semibold uppercase tracking-wide text-[#777777]">
                    Steps in {preview.language === "sw" ? "Kiswahili" : "English"} (
                    {preview.steps.length})
                  </div>
                  {preview.steps.map((step) => (
                    <div
                      key={step.stepOrder}
                      className="rounded-[10px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <span className="font-semibold text-[#2457C5]">
                          Step {step.stepOrder}
                        </span>
                        <span className="text-[#777777]">
                          Expected about <strong>{formatShortNairobiDate(step.expectedDate)}</strong>{" "}
                          (day {step.totalWorkingDays} · +{step.delayWorkingDays} working{" "}
                          {step.delayWorkingDays === 1 ? "day" : "days"})
                        </span>
                      </div>
                      {!step.templateFound ? (
                        <div className="rounded-[6px] bg-[#FDECEA] px-2.5 py-1.5 text-[12px] text-[#C4251D]">
                          {step.missingLanguageNote ??
                            `No active template found (${step.templateSlug}).`}
                        </div>
                      ) : (
                        <>
                          <div className="text-[13px] font-semibold text-[#1D1D1F]">
                            {step.subject}
                          </div>
                          <div className="text-[12px] leading-[18px] text-[#1D1D1F] whitespace-pre-wrap break-words">
                            {step.body}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E8E8ED]">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={starting || loadingPreview || !preview?.eligible}
                onClick={() => void handleStart()}
                className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-50 cursor-pointer"
              >
                {starting ? "Starting..." : "Start follow-up sequence"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
