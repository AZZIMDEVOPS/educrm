"use client";

import { useState } from "react";
import {
  ACCEPTANCE_METHODS,
  type ApplicationStage,
  canEnterLostFrom,
  canEnterWaitlistFrom,
  formatStageLabel,
  getNextStage,
  getPrevStage,
} from "@/lib/pipeline-stages";

export interface MoveStageApplicationInfo {
  applicationId: string;
  reference: string;
  childName: string;
  gradeId?: string | null;
  gradeName: string | null;
  gradeNotSure?: boolean;
  intakeId?: string | null;
  intakeName: string | null;
  intakeNotSure?: boolean;
  stage: ApplicationStage;
  offerExpiresAt: string | null;
  offerLapsedAt: string | null;
  admissionNumber: string | null;
}

export interface LostReasonOption {
  id: string;
  slug: string;
  label: string;
  requiresNote: boolean;
}

export interface GradeSelectOption {
  id: string;
  name: string;
  sectionName?: string;
}

export interface IntakeSelectOption {
  id: string;
  name: string;
}

export interface WaitlistPromptInfo {
  masked: boolean;
  applicationId: string | null;
  familyId: string | null;
  childName: string | null;
  reference: string | null;
  waitlistPosition: number | null;
  gradeName: string;
  intakeName: string;
  ownerName: string | null;
}

type ModalMode =
  | "advance"
  | "backward"
  | "extend_offer"
  | "waitlisted"
  | "lost"
  | "reopen";

interface MoveStageModalProps {
  application: MoveStageApplicationInfo;
  lostReasons: LostReasonOption[];
  gradeOptions?: GradeSelectOption[];
  intakeOptions?: IntakeSelectOption[];
  canMoveBackward: boolean;
  initialMode?: ModalMode;
  onClose: () => void;
  onSuccess: (info: { message: string; waitlistPrompt?: WaitlistPromptInfo | null }) => void;
}

function defaultDateInput(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function defaultDatetimeLocalInput(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`;
}

export function MoveStageModal({
  application,
  lostReasons,
  gradeOptions = [],
  intakeOptions = [],
  canMoveBackward,
  initialMode,
  onClose,
  onSuccess,
}: MoveStageModalProps) {
  const nextStage = getNextStage(application.stage);
  const prevStage = canMoveBackward ? getPrevStage(application.stage) : null;
  const isExit = application.stage === "waitlisted" || application.stage === "lost";
  const isOfferLapsed =
    application.stage === "offer_issued" && Boolean(application.offerLapsedAt);
  const allowWaitlist = canEnterWaitlistFrom(application.stage);
  const allowLost = canEnterLostFrom(application.stage);

  const missingGrade = !application.gradeId || Boolean(application.gradeNotSure);
  const missingIntake = !application.intakeId || Boolean(application.intakeNotSure);

  const defaultMode: ModalMode =
    initialMode ??
    (isExit
      ? "reopen"
      : isOfferLapsed
        ? "extend_offer"
        : nextStage
          ? "advance"
          : prevStage
            ? "backward"
            : "lost");

  const [mode, setMode] = useState<ModalMode>(defaultMode);
  const [reason, setReason] = useState("");
  const [selectedGradeId, setSelectedGradeId] = useState(
    !application.gradeNotSure && application.gradeId ? application.gradeId : ""
  );
  const [selectedIntakeId, setSelectedIntakeId] = useState(
    !application.intakeNotSure && application.intakeId ? application.intakeId : ""
  );
  const [offerExpiryDate, setOfferExpiryDate] = useState(() => defaultDateInput(7));
  const [waitlistBypassReason, setWaitlistBypassReason] = useState("");
  const [waitlistBypassWarning, setWaitlistBypassWarning] = useState<string | null>(null);
  const [acceptedDate, setAcceptedDate] = useState(() => defaultDateInput(0));
  const [acceptanceMethod, setAcceptanceMethod] = useState<string>("");
  const [acceptanceFeePaid, setAcceptanceFeePaid] = useState(false);
  const [admissionNumber, setAdmissionNumber] = useState("");
  const [lostReasonId, setLostReasonId] = useState("");
  const [lostReasonNote, setLostReasonNote] = useState("");
  const [callOutcome, setCallOutcome] = useState("");
  const [reopenNextTitle, setReopenNextTitle] = useState(
    `Follow up on reopened application for ${application.childName}`
  );
  const [reopenNextDue, setReopenNextDue] = useState(() => defaultDatetimeLocalInput(1));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const selectedLostReason = lostReasons.find((r) => r.id === lostReasonId);
  const needsInlineGradeIntake =
    ((mode === "advance" && nextStage === "qualified") || mode === "waitlisted") &&
    (missingGrade || missingIntake);

  async function submitWaitlistDirectly() {
    setSubmitting(true);
    setError(null);
    setErrorCode(null);
    try {
      const res = await fetch(`/api/applications/${application.applicationId}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toStage: "waitlisted",
          reason: "Grade full — moved to waitlist",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not move to Waitlisted.");
        setErrorCode(data.code ?? null);
        return;
      }
      onSuccess({
        message: `${application.childName} moved to Waitlisted (#${data.result?.waitlistPosition ?? 1}).`,
        waitlistPrompt: data.result?.waitlistPrompt ?? null,
      });
    } catch {
      setError("Network error. Nothing was changed — try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setErrorCode(null);

    try {
      if (mode === "reopen") {
        const res = await fetch(`/api/applications/${application.applicationId}/reopen`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            note: reason.trim() || undefined,
            nextStepTitle: reopenNextTitle.trim() || undefined,
            nextStepDueAt: reopenNextDue ? new Date(reopenNextDue).toISOString() : undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "Could not reopen application.");
          setErrorCode(data.code ?? null);
          return;
        }
        onSuccess({
          message: `${application.childName} reopened to ${formatStageLabel(data.result.toStage)}.`,
        });
        return;
      }

      if (mode === "extend_offer") {
        const isoExpiry = new Date(`${offerExpiryDate}T17:00:00+03:00`).toISOString();
        const res = await fetch(
          `/api/applications/${application.applicationId}/extend-offer`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              offerExpiresAt: isoExpiry,
              reason: reason.trim() || undefined,
              waitlistBypassReason: waitlistBypassReason.trim() || undefined,
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          if (data.code === "WAITLIST_BYPASS_REASON_REQUIRED") {
            setWaitlistBypassWarning(data.error);
          } else {
            setError(data.error ?? "Could not extend offer.");
          }
          setErrorCode(data.code ?? null);
          return;
        }
        onSuccess({
          message: `Offer for ${application.childName} extended to ${offerExpiryDate}.`,
        });
        return;
      }

      const targetStage =
        mode === "advance"
          ? nextStage
          : mode === "backward"
            ? prevStage
            : mode === "waitlisted"
              ? "waitlisted"
              : "lost";

      if (!targetStage) {
        setError("Choose a valid stage move.");
        return;
      }

      const payload: Record<string, unknown> = {
        toStage: targetStage,
      };

      if (needsInlineGradeIntake) {
        if (selectedGradeId) payload.gradeId = selectedGradeId;
        if (selectedIntakeId) payload.intakeId = selectedIntakeId;
      }

      if (mode === "advance" && application.stage === "new") {
        if (!callOutcome) {
          setError("Tell us whether you have reached the parent before moving out of New.");
          return;
        }
        payload.callOutcome = callOutcome;
      }

      if (mode === "backward") {
        payload.reason = reason.trim();
        if (application.stage === "accepted" && targetStage === "offer_issued") {
          payload.offerExpiresAt = new Date(`${offerExpiryDate}T17:00:00+03:00`).toISOString();
        }
      } else if (targetStage === "offer_issued") {
        payload.offerExpiresAt = new Date(`${offerExpiryDate}T17:00:00+03:00`).toISOString();
        if (waitlistBypassReason.trim()) {
          payload.waitlistBypassReason = waitlistBypassReason.trim();
        }
      } else if (targetStage === "accepted") {
        const todayStr = defaultDateInput(0);
        payload.acceptedAt =
          acceptedDate === todayStr
            ? new Date().toISOString()
            : new Date(`${acceptedDate}T12:00:00+03:00`).toISOString();
        payload.acceptanceMethod = acceptanceMethod;
        payload.acceptanceFeePaid = acceptanceFeePaid;
      } else if (targetStage === "enrolled") {
        payload.admissionNumber = admissionNumber.trim();
      } else if (targetStage === "waitlisted") {
        payload.reason = reason.trim() || undefined;
      } else if (targetStage === "lost") {
        payload.lostReasonId = lostReasonId;
        payload.lostReasonNote = lostReasonNote.trim() || undefined;
      }

      const res = await fetch(`/api/applications/${application.applicationId}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "WAITLIST_BYPASS_REASON_REQUIRED") {
          setWaitlistBypassWarning(data.error);
        } else {
          setError(data.error ?? "Could not move stage.");
        }
        setErrorCode(data.code ?? null);
        return;
      }

      onSuccess({
        message: `${application.childName} moved to ${formatStageLabel(targetStage)}.`,
        waitlistPrompt: data.result?.waitlistPrompt ?? null,
      });
    } catch {
      setError("Network error. Nothing was changed — try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1D1D1F]/40 backdrop-blur-[4px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-stage-title"
    >
      <div className="w-full max-w-lg rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 sm:p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="move-stage-title"
              className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]"
            >
              Move stage — {application.childName}
            </h2>
            <p className="m-0 mt-1 text-[13px] text-[#777777]">
              {application.reference} · {application.gradeName ?? "Grade not chosen"} ·{" "}
              {application.intakeName ?? "Intake not chosen"} · Currently{" "}
              <strong className="text-[#1D1D1F]">{formatStageLabel(application.stage)}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7]"
          >
            Close
          </button>
        </div>

        {/* Action tabs */}
        <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Choose stage action">
          {!isExit && nextStage && !isOfferLapsed && (
            <button
              type="button"
              onClick={() => {
                setMode("advance");
                setError(null);
                setWaitlistBypassWarning(null);
              }}
              aria-pressed={mode === "advance"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "advance"
                  ? "bg-[#7720E9] text-white border-[#7720E9]"
                  : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F5F5F7]"
              }`}
            >
              Move to {formatStageLabel(nextStage)}
            </button>
          )}
          {application.stage === "offer_issued" && (
            <button
              type="button"
              onClick={() => {
                setMode("extend_offer");
                setError(null);
                setWaitlistBypassWarning(null);
              }}
              aria-pressed={mode === "extend_offer"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "extend_offer"
                  ? "bg-[#7720E9] text-white border-[#7720E9]"
                  : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F5F5F7]"
              }`}
            >
              {isOfferLapsed ? "Extend lapsed offer" : "Extend offer"}
            </button>
          )}
          {isExit && (
            <button
              type="button"
              onClick={() => {
                setMode("reopen");
                setError(null);
              }}
              aria-pressed={mode === "reopen"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "reopen"
                  ? "bg-[#7720E9] text-white border-[#7720E9]"
                  : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F5F5F7]"
              }`}
            >
              Reopen application
            </button>
          )}
          {prevStage && (
            <button
              type="button"
              onClick={() => {
                setMode("backward");
                setError(null);
              }}
              aria-pressed={mode === "backward"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "backward"
                  ? "bg-[#7720E9] text-white border-[#7720E9]"
                  : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F5F5F7]"
              }`}
            >
              Move back to {formatStageLabel(prevStage)}
            </button>
          )}
          {allowWaitlist && (
            <button
              type="button"
              onClick={() => {
                setMode("waitlisted");
                setError(null);
              }}
              aria-pressed={mode === "waitlisted"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "waitlisted"
                  ? "bg-[#7720E9] text-white border-[#7720E9]"
                  : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F5F5F7]"
              }`}
            >
              Waitlist
            </button>
          )}
          {allowLost && (
            <button
              type="button"
              onClick={() => {
                setMode("lost");
                setError(null);
              }}
              aria-pressed={mode === "lost"}
              className={`min-h-[40px] rounded-[8px] px-3 text-[13px] font-medium border ${
                mode === "lost"
                  ? "bg-[#C4251D] text-white border-[#C4251D]"
                  : "bg-white text-[#C4251D] border-[#F3C4C0] hover:bg-[#FDECEA]"
              }`}
            >
              Mark as Lost
            </button>
          )}
        </div>

        {isOfferLapsed && (
          <div className="mt-4 rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3.5 py-2.5 text-[13px] text-[#C4251D]">
            <strong>Offer lapsed:</strong> the reserved place was released automatically. Extend the
            offer if a place is still free, or mark it as Lost.
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4">
          {/* Moving out of New: ask whether the parent has been reached (Milestone 4 review item 3) */}
          {mode === "advance" && application.stage === "new" && (
            <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3.5 flex flex-col gap-2">
              <label
                htmlFor="ms-call-outcome"
                className="block text-[13px] font-medium text-[#1D1D1F]"
              >
                Have you reached the parent?
              </label>
              <select
                id="ms-call-outcome"
                required
                value={callOutcome}
                onChange={(e) => setCallOutcome(e.target.value)}
                className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
              >
                <option value="">Choose outcome...</option>
                <option value="answered">Yes — spoke with parent (stops response clock)</option>
                <option value="no_answer">Called — no answer (clock keeps running)</option>
                <option value="busy">Called — line busy (clock keeps running)</option>
                <option value="wrong_number">Called — wrong number (clock keeps running)</option>
                <option value="not_called">Not yet — haven&apos;t called (clock keeps running)</option>
              </select>
              <p className="m-0 text-[12px] text-[#777777]">
                Only a real reply (Answered, a meeting, or an attended visit) stops the response clock.
              </p>
            </div>
          )}

          {/* Inline grade & intake selectors when missing (item 1) */}
          {needsInlineGradeIntake && (
            <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3.5 flex flex-col gap-3">
              <div className="text-[13px] font-medium text-[#1D1D1F]">
                Choose grade and intake to continue
              </div>
              {missingGrade && gradeOptions.length > 0 && (
                <div>
                  <label
                    htmlFor="ms-inline-grade"
                    className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
                  >
                    Grade wanted
                  </label>
                  <select
                    id="ms-inline-grade"
                    required
                    value={selectedGradeId}
                    onChange={(e) => setSelectedGradeId(e.target.value)}
                    className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                  >
                    <option value="">Choose a grade...</option>
                    {gradeOptions.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.sectionName ? `${g.sectionName} — ${g.name}` : g.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {missingIntake && intakeOptions.length > 0 && (
                <div>
                  <label
                    htmlFor="ms-inline-intake"
                    className="block text-[13px] font-medium text-[#1D1D1F] mb-1"
                  >
                    Intake
                  </label>
                  <select
                    id="ms-inline-intake"
                    required
                    value={selectedIntakeId}
                    onChange={(e) => setSelectedIntakeId(e.target.value)}
                    className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                  >
                    <option value="">Choose an intake...</option>
                    {intakeOptions.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {mode === "advance" && nextStage === "offer_issued" && (
            <div>
              <label
                htmlFor="ms-offer-expiry"
                className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
              >
                Offer expiry date
              </label>
              <input
                id="ms-offer-expiry"
                type="date"
                required
                value={offerExpiryDate}
                onChange={(e) => setOfferExpiryDate(e.target.value)}
                className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
              />
              <p className="mt-1 text-[12px] text-[#777777]">
                Issuing an offer reserves 1 place in {application.gradeName ?? "this grade"} until
                5:00 PM Nairobi time on this date.
              </p>
            </div>
          )}

          {mode === "advance" && nextStage === "accepted" && (
            <div className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="ms-accepted-date"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Acceptance date
                </label>
                <input
                  id="ms-accepted-date"
                  type="date"
                  required
                  max={defaultDateInput(0)}
                  value={acceptedDate}
                  onChange={(e) => setAcceptedDate(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="ms-acceptance-method"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  How did the family accept?
                </label>
                <select
                  id="ms-acceptance-method"
                  required
                  value={acceptanceMethod}
                  onChange={(e) => setAcceptanceMethod(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  <option value="">Choose...</option>
                  {ACCEPTANCE_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-[14px] text-[#1D1D1F]">
                <input
                  type="checkbox"
                  checked={acceptanceFeePaid}
                  onChange={(e) => setAcceptanceFeePaid(e.target.checked)}
                  className="w-[20px] h-[20px] accent-[#7720E9]"
                />
                <span>Acceptance fee paid (recorded outside PREMIUM EDUCATIONAL INSTITUTION CRM)</span>
              </label>
            </div>
          )}

          {mode === "advance" && nextStage === "enrolled" && (
            <div>
              <label
                htmlFor="ms-admission-number"
                className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
              >
                OnlineSMIS admission number
              </label>
              <input
                id="ms-admission-number"
                type="text"
                required
                placeholder="Type the admission number from OnlineSMIS"
                value={admissionNumber}
                onChange={(e) => setAdmissionNumber(e.target.value)}
                className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
              />
              <p className="mt-1 text-[12px] text-[#777777]">
                Create the learner in OnlineSMIS first, then type their admission number here. MEC
                ONE never generates admission numbers.
              </p>
            </div>
          )}

          {mode === "extend_offer" && (
            <div className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="ms-extend-date"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  New offer expiry date
                </label>
                <input
                  id="ms-extend-date"
                  type="date"
                  required
                  value={offerExpiryDate}
                  onChange={(e) => setOfferExpiryDate(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="ms-extend-reason"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Note (optional)
                </label>
                <input
                  id="ms-extend-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Parent requested extra week for fee transfer"
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
            </div>
          )}

          {/* Waitlist bypass warning & required reason (item 9) */}
          {waitlistBypassWarning &&
            (mode === "extend_offer" || (mode === "advance" && nextStage === "offer_issued")) && (
              <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] p-3.5 flex flex-col gap-2">
                <p className="m-0 text-[13px] text-[#2457C5] font-medium">
                  {waitlistBypassWarning}
                </p>
                <label
                  htmlFor="ms-waitlist-bypass-reason"
                  className="block text-[13px] font-medium text-[#1D1D1F]"
                >
                  Reason for issuing ahead of the waitlist (required)
                </label>
                <textarea
                  id="ms-waitlist-bypass-reason"
                  required
                  rows={2}
                  value={waitlistBypassReason}
                  onChange={(e) => setWaitlistBypassReason(e.target.value)}
                  placeholder="e.g. Sibling priority approved by Head of Admissions"
                  className="w-full rounded-[10px] border border-[#D2D2DA] bg-white p-2.5 text-[14px] text-[#1D1D1F]"
                />
              </div>
            )}

          {mode === "backward" && prevStage && (
            <div className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="ms-back-reason"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Reason for moving back to {formatStageLabel(prevStage)} (required)
                </label>
                <textarea
                  id="ms-back-reason"
                  required
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Explain why this application is moving back one stage"
                  className="w-full rounded-[10px] border border-[#D2D2DA] p-2.5 text-[14px] text-[#1D1D1F]"
                />
              </div>
              {application.stage === "accepted" && prevStage === "offer_issued" && (
                <div>
                  <label
                    htmlFor="ms-back-expiry"
                    className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                  >
                    Offer expiry date
                  </label>
                  <input
                    id="ms-back-expiry"
                    type="date"
                    required
                    value={offerExpiryDate}
                    onChange={(e) => setOfferExpiryDate(e.target.value)}
                    className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                  />
                </div>
              )}
              {application.stage === "offer_issued" && (
                <p className="m-0 text-[12px] text-[#777777]">
                  Moving back to Interview or assessment releases the reserved place for this grade.
                </p>
              )}
            </div>
          )}

          {mode === "waitlisted" && (
            <div>
              <label
                htmlFor="ms-waitlist-note"
                className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
              >
                Note (optional)
              </label>
              <input
                id="ms-waitlist-note"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Grade full for Term 2, parent happy to wait"
                className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
              />
            </div>
          )}

          {mode === "lost" && (
            <div className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="ms-lost-reason"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Reason
                </label>
                <select
                  id="ms-lost-reason"
                  required
                  value={lostReasonId}
                  onChange={(e) => setLostReasonId(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
                >
                  <option value="">Choose...</option>
                  {lostReasons.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="ms-lost-note"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Note {selectedLostReason?.requiresNote ? "(required)" : "(optional)"}
                </label>
                <textarea
                  id="ms-lost-note"
                  rows={2}
                  required={Boolean(selectedLostReason?.requiresNote)}
                  value={lostReasonNote}
                  onChange={(e) => setLostReasonNote(e.target.value)}
                  placeholder="Add helpful context for next intake"
                  className="w-full rounded-[10px] border border-[#D2D2DA] p-2.5 text-[14px] text-[#1D1D1F]"
                />
              </div>
            </div>
          )}

          {mode === "reopen" && (
            <div className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="ms-reopen-next-title"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Next step
                </label>
                <input
                  id="ms-reopen-next-title"
                  type="text"
                  required
                  value={reopenNextTitle}
                  onChange={(e) => setReopenNextTitle(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="ms-reopen-next-due"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Next step date &amp; time
                </label>
                <input
                  id="ms-reopen-next-due"
                  type="datetime-local"
                  required
                  value={reopenNextDue}
                  onChange={(e) => setReopenNextDue(e.target.value)}
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
              <div>
                <label
                  htmlFor="ms-reopen-note"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1"
                >
                  Reopen note (optional)
                </label>
                <input
                  id="ms-reopen-note"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Place opened up / family re-contacted school"
                  className="w-full min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px] text-[#1D1D1F]"
                />
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3.5 py-2.5 text-[13px] text-[#C4251D]">
              <p className="m-0">{error}</p>
              {errorCode === "GRADE_FULL" && allowWaitlist && mode !== "waitlisted" && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitWaitlistDirectly()}
                  className="mt-2 inline-flex min-h-[36px] items-center rounded-[8px] border border-[#C4251D] bg-white px-3 text-[13px] font-medium text-[#C4251D] hover:bg-[#FDECEA] disabled:opacity-60"
                >
                  {submitting ? "Moving to Waitlisted..." : "Move to Waitlisted instead"}
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className={`min-h-[44px] rounded-[8px] px-4 text-[14px] font-medium text-white disabled:opacity-60 ${
                mode === "lost"
                  ? "bg-[#C4251D] hover:bg-[#C4251D]"
                  : "bg-[#7720E9] hover:bg-[#6315CB]"
              }`}
            >
              {submitting
                ? "Saving..."
                : mode === "advance" && nextStage
                  ? `Confirm move to ${formatStageLabel(nextStage)}`
                  : mode === "backward" && prevStage
                    ? `Move back to ${formatStageLabel(prevStage)}`
                    : mode === "extend_offer"
                      ? "Save new expiry date"
                      : mode === "waitlisted"
                        ? "Move to Waitlisted"
                        : mode === "lost"
                          ? "Mark as Lost"
                          : "Reopen application"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
