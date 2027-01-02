"use client";

import { useState } from "react";
import Link from "next/link";
import { Paperclip } from "lucide-react";

export interface QueueMessageItem {
  id: string;
  familyId: string;
  familyName: string;
  applicationId: string | null;
  childName: string | null;
  reference: string | null;
  guardianId: string;
  guardianName: string;
  toEmail: string;
  ownerId: string | null;
  ownerName: string;
  channel: string;
  language: string;
  category: "service" | "marketing";
  messageKind: string;
  templateId: string | null;
  templateName: string;
  templateVersion: number | null;
  templateApprovalStatus: string | null;
  templateEdited: boolean;
  subject: string;
  body: string;
  contentHash: string | null;
  status: string;
  scheduledReason: string | null;
  scheduledAfter: string | null;
  errorMessage: string | null;
  attachmentDocumentId: string | null;
  attachmentFilename: string | null;
  attachmentHasDraftFooter: boolean;
  sequenceEnrolmentId?: string | null;
  sequenceStepOrder?: number | null;
  sequenceTotalSteps?: number | null;
  createdAt: string;
}

function formatScheduledLabel(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("en-KE", {
      timeZone: "Africa/Nairobi",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return iso;
  }
}

export function MessageReleaseCard({
  msg,
  showFamilyLink = true,
  onChanged,
}: {
  msg: QueueMessageItem;
  showFamilyLink?: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(msg.subject);
  const [body, setBody] = useState(msg.body);
  const [showOverride, setShowOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function handleRelease(override = false) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/messages/${msg.id}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedContentHash: msg.contentHash ?? undefined,
          overrideQuietHours: override,
          overrideReason: override ? overrideReason : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not release message." });
        if (res.status === 409) {
          await onChanged();
        }
        return;
      }
      if (json.status === "scheduled") {
        const when = formatScheduledLabel(json.message?.scheduledAfter ?? null);
        setFeedback({
          tone: "ok",
          text:
            json.scheduledReason === "quiet_hours"
              ? `Held for quiet hours — will send on ${when}.`
              : `Scheduled — will send on ${when}.`,
        });
      } else if (json.status === "sent") {
        setFeedback({ tone: "ok", text: "Message released and sent." });
      } else if (json.status === "uncertain") {
        setFeedback({
          tone: "err",
          text: "Delivery uncertain — check the admissions mailbox before resending.",
        });
      } else if (json.status === "cancelled") {
        setFeedback({
          tone: "err",
          text: `Cancelled before sending: ${json.reason ?? "facts changed"}.`,
        });
      }
      setShowOverride(false);
      await onChanged();
    } catch {
      setFeedback({ tone: "err", text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/messages/${msg.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, body }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not save edits." });
        return;
      }
      setEditing(false);
      setFeedback({
        tone: "ok",
        text: json.returnedToQueue
          ? "Saved and returned to the queue for a fresh release."
          : "Message updated.",
      });
      await onChanged();
    } catch {
      setFeedback({ tone: "err", text: "Network error. Could not save edits." });
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(sequenceCancelMode?: "skip" | "stop") {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/messages/${msg.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason:
            sequenceCancelMode === "skip"
              ? "Step skipped by staff"
              : sequenceCancelMode === "stop"
                ? "Sequence stopped by staff"
                : "Cancelled by staff",
          sequenceCancelMode,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not cancel message." });
        return;
      }
      setConfirmCancel(false);
      await onChanged();
    } catch {
      setFeedback({ tone: "err", text: "Network error. Could not cancel message." });
    } finally {
      setBusy(false);
    }
  }

  const isScheduled = msg.status === "scheduled" || msg.status === "held_quiet_hours";
  const isUncertain = msg.status === "uncertain";
  const isFailed = msg.status === "failed";

  return (
    <article className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {showFamilyLink ? (
              <Link
                href={`/families/${msg.familyId}`}
                className="text-[14px] leading-[22px] font-semibold text-[#1D1D1F] hover:text-[#2457C5] no-underline"
              >
                {msg.guardianName}
              </Link>
            ) : (
              <span className="text-[14px] leading-[22px] font-semibold text-[#1D1D1F]">
                {msg.guardianName}
              </span>
            )}
            <span className="text-[12px] text-[#777777]">({msg.toEmail})</span>
          </div>
          <div className="text-[12px] leading-[18px] text-[#777777] flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
            <span>Email</span>
            <span>·</span>
            <span>
              {msg.templateName}
              {msg.templateVersion ? ` v${msg.templateVersion}` : ""}
            </span>
            <span>·</span>
            <span className="capitalize">{msg.category}</span>
            <span>·</span>
            <span>{msg.language === "sw" ? "Kiswahili" : "English"}</span>
            {msg.childName && (
              <>
                <span>·</span>
                <span>
                  {msg.childName}
                  {msg.reference ? ` (${msg.reference})` : ""}
                </span>
              </>
            )}
            {msg.templateEdited && (
              <span className="rounded bg-[#EDF2FC] px-1.5 py-0.2 text-[#2457C5] font-medium">
                Edited
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {msg.messageKind === "sequence" &&
            msg.sequenceStepOrder &&
            msg.sequenceTotalSteps && (
              <span className="rounded-[6px] bg-[#EDF2FC] px-2.5 py-1 text-[12px] font-medium text-[#2457C5]">
                Follow-up, step {msg.sequenceStepOrder} of {msg.sequenceTotalSteps}
              </span>
            )}
          {isScheduled && (
            <span className="rounded-[6px] bg-[#EDF2FC] px-2.5 py-1 text-[12px] font-medium text-[#2457C5]">
              {msg.scheduledReason === "quiet_hours" ? "Quiet hours" : "Scheduled"} ·{" "}
              {formatScheduledLabel(msg.scheduledAfter)}
            </span>
          )}
          {isFailed && (
            <span className="rounded-[6px] bg-[#FDECEA] px-2.5 py-1 text-[12px] font-medium text-[#C4251D]">
              Failed
            </span>
          )}
          {isUncertain && (
            <span className="rounded-[6px] bg-[#FDECEA] px-2.5 py-1 text-[12px] font-medium text-[#C4251D]">
              Delivery uncertain — check mailbox
            </span>
          )}
          {msg.status === "queued" && (
            <span className="rounded-[6px] bg-[#EDF2FC] px-2.5 py-1 text-[12px] font-medium text-[#2457C5]">
              Waiting to release
            </span>
          )}
        </div>
      </div>

      {msg.errorMessage && (
        <div
          role="alert"
          className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[12px] text-[#C4251D]"
        >
          {msg.errorMessage}
        </div>
      )}

      {editing ? (
        <div className="flex flex-col gap-2.5 rounded-[10px] border border-[#D2D2DA] bg-[#FAFAFC] p-3">
          {isScheduled && (
            <p className="m-0 text-[12px] text-[#2457C5]">
              Saving edits to a scheduled message returns it to the queue for a fresh release.
            </p>
          )}
          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Subject
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Message
            <textarea
              rows={6}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="rounded-[10px] border border-[#D2D2DA] bg-white p-3 text-[14px] leading-[22px] text-[#1D1D1F]"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveEdit()}
              className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Saving..." : "Save changes"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setSubject(msg.subject);
                setBody(msg.body);
              }}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] cursor-pointer"
            >
              Cancel edit
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 text-[13px] leading-[20px] text-[#1D1D1F]">
          <div className="font-semibold mb-1.5">{msg.subject}</div>
          <div className="whitespace-pre-wrap break-words">{msg.body}</div>
          {msg.attachmentDocumentId && (
            <div className="mt-2 pt-2 border-t border-[#E8E8ED] flex items-center gap-1.5 text-[12px]">
              <Paperclip className="w-3.5 h-3.5 text-[#2457C5]" aria-hidden="true" />
              <a
                href={`/api/documents/${msg.attachmentDocumentId}/file`}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-[#2457C5] underline"
              >
                {msg.attachmentFilename ?? "Offer letter PDF"}
              </a>
              {msg.attachmentHasDraftFooter && (
                <span className="text-[#2457C5]">(Draft footer — awaiting approval)</span>
              )}
            </div>
          )}
        </div>
      )}

      {showOverride && (
        <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] p-3 flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Reason for overriding quiet hours (logged in audit trail)
            <input
              type="text"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="e.g. Parent asked for confirmation tonight"
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || overrideReason.trim().length < 5}
              onClick={() => void handleRelease(true)}
              className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white disabled:opacity-50 cursor-pointer"
            >
              Send now (override)
            </button>
            <button
              type="button"
              onClick={() => setShowOverride(false)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] cursor-pointer"
            >
              Back
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.tone === "err" ? "alert" : "status"}
          className={`rounded-[8px] px-3 py-2 text-[13px] ${
            feedback.tone === "err"
              ? "bg-[#FDECEA] text-[#C4251D]"
              : "bg-[#E6F4EC] text-[#17613F]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {!editing && (
        <div className="flex flex-wrap items-center gap-2">
          {(msg.status === "queued" || isFailed) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRelease(false)}
              className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Releasing..." : isFailed ? "Retry send" : "Release"}
            </button>
          )}
          {isScheduled && !showOverride && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowOverride(true)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#2457C5] hover:bg-[#EDF2FC] cursor-pointer"
            >
              Override quiet hours
            </button>
          )}
          {!isUncertain && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditing(true)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] cursor-pointer"
            >
              Edit
            </button>
          )}
          {confirmCancel ? (
            msg.messageKind === "sequence" && msg.sequenceEnrolmentId ? (
              <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]">
                <span>Skip just this step, or stop the whole follow-up sequence?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel("skip")}
                  className="min-h-[34px] rounded-[6px] border border-[#2457C5] bg-white px-3 text-[12px] font-medium text-[#2457C5] disabled:opacity-60 cursor-pointer"
                >
                  {busy ? "Working..." : "Skip this step"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel("stop")}
                  className="min-h-[34px] rounded-[6px] bg-[#C4251D] px-3 text-[12px] font-medium text-white disabled:opacity-60 cursor-pointer"
                >
                  {busy ? "Working..." : "Stop the sequence"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmCancel(false)}
                  className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                >
                  Keep
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-1.5 text-[13px] text-[#C4251D]">
                <span>Cancel this waiting message?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel()}
                  className="min-h-[34px] rounded-[6px] bg-[#C4251D] px-3 text-[12px] font-medium text-white disabled:opacity-60 cursor-pointer"
                >
                  {busy ? "Cancelling..." : "Confirm cancel"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmCancel(false)}
                  className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                >
                  Keep
                </button>
              </div>
            )
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmCancel(true)}
              className="min-h-[44px] rounded-[8px] border-0 bg-transparent px-3 text-[13px] font-medium text-[#777777] hover:text-[#C4251D] cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </article>
  );
}
