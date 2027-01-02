"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ClipboardList, Copy, Link2Off, Mail, PenLine, RotateCcw } from "lucide-react";
import { StatusPill } from "@/components/ui/primitives";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";
import { formatDateNairobi, formatDateTimeNairobi } from "@/lib/format";
import type { ApplicationFormSummary } from "@/server/services/application-form-service";

interface AnswerRow {
  key: string;
  label: string;
  value: string;
}

const STATUS = {
  not_started: { tone: "on_track", label: "Not started" },
  in_progress: { tone: "info", label: "Started" },
  submitted: { tone: "done", label: "Sent" },
} as const;

const ACTION =
  "inline-flex items-center gap-1.5 min-h-[32px] text-[12px] font-medium text-[#2457C5] hover:text-[#2457C5] bg-transparent border-0 p-0 cursor-pointer disabled:opacity-60";

/** One child's application form on the family record: its progress, link and answers. */
export function ApplicationFormSection({
  familyId,
  applicationId,
  childName,
  form,
  canEdit,
  onUpdated,
}: {
  familyId: string;
  applicationId: string;
  childName: string;
  form: ApplicationFormSummary;
  canEdit: boolean;
  onUpdated: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** Shown to copy by hand when the browser does not allow copying. */
  const [visibleLink, setVisibleLink] = useState("");
  const [answers, setAnswers] = useState<{
    rows: AnswerRow[];
    declaredBy: string | null;
    hasReligionHealth: boolean;
  } | null>(null);
  const [religionHealth, setReligionHealth] = useState<AnswerRow[] | null>(null);
  const [confirming, setConfirming] = useState<"turn-off" | "reopen" | null>(null);

  // A closed application that never had a form has nothing to show
  if (form.unavailable && form.status === "not_started" && !canEdit) return null;

  const base = `/api/applications/${applicationId}/form`;

  /** Calls the server and returns its answer, or null after showing what went wrong. */
  const call = async <T,>(path: string, method: string, body?: object): Promise<T | null> => {
    setBusy(true);
    setError("");
    setNotice("");
    setVisibleLink("");
    try {
      const res = await fetch(base + path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "That did not work. Please try again.");
        return null;
      }
      return data as T;
    } catch {
      setError("Network error. Please try again.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    const link = await call<{ url: string; expiresAt: string; replacedVisitorLink: boolean }>(
      "/link",
      "POST",
      { action: "copy" }
    );
    if (!link) return;
    const until = `It works until ${formatDateNairobi(link.expiresAt)}, and longer if the family keeps using it.${
      link.replacedVisitorLink ? " The link from when the form was begun has stopped working." : ""
    }`;
    try {
      await navigator.clipboard.writeText(link.url);
      setNotice(`Link copied. Send it only to this family. ${until}`);
    } catch {
      setVisibleLink(link.url);
      setNotice(`Copy this link and send it only to this family. ${until}`);
    }
    await onUpdated();
  };

  const emailLink = async () => {
    const draft = await call<{ toEmail: string; alreadyWaiting: boolean }>("/link", "POST", {
      action: "email",
    });
    if (!draft) return;
    setNotice(
      draft.alreadyWaiting
        ? `An email with the link to ${draft.toEmail} is already waiting for approval.`
        : `Email to ${draft.toEmail} drafted. It goes out once it is approved in My day.`
    );
    await onUpdated();
  };

  const confirm = async () => {
    const done =
      confirming === "turn-off" ? await call("/link", "DELETE") : await call("/reopen", "POST");
    if (!done) return;
    setNotice(
      confirming === "turn-off"
        ? "The link no longer works. Copying or emailing it again makes a new one."
        : "The family can change their answers again. Copy or email them the link."
    );
    setConfirming(null);
    setAnswers(null);
    await onUpdated();
  };

  const toggleAnswers = async () => {
    setReligionHealth(null);
    if (answers) {
      setAnswers(null);
      return;
    }
    const data = await call<{
      answers: AnswerRow[];
      declarationName: string | null;
      hasReligionHealth: boolean;
    }>("", "GET");
    if (!data) return;
    setAnswers({
      rows: data.answers,
      declaredBy: data.declarationName,
      hasReligionHealth: data.hasReligionHealth,
    });
  };

  const showReligionHealth = async () => {
    const data = await call<{ answers: AnswerRow[] }>("/religion-health", "GET");
    if (data) setReligionHealth(data.answers);
  };

  const status = STATUS[form.status];
  const detail =
    form.status === "submitted" && form.submittedAt
      ? `Sent ${formatDateTimeNairobi(form.submittedAt)} by ${form.submittedByName ?? "the family"}`
      : form.lastSavedAt
        ? `Last saved ${formatDateTimeNairobi(form.lastSavedAt)} by ${form.lastSavedByName ?? "the family"}`
        : form.unavailable;
  const canWork = canEdit && !form.unavailable;

  return (
    <section
      aria-label={`Application form for ${childName}`}
      className="mt-4 pt-3 border-t border-[#E8E8ED] flex flex-col gap-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-[12px] font-semibold uppercase tracking-wide text-[#777777]">
          Application form
        </h4>
        <StatusPill tone={status.tone} label={status.label} showIcon={false} />
      </div>
      {detail && <p className="m-0 text-[12px] text-[#777777]">{detail}</p>}
      {canEdit && form.linkExpiresAt && !form.unavailable && (
        <p className="m-0 text-[12px] text-[#777777]">
          The family&apos;s link works until {formatDateNairobi(form.linkExpiresAt)}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5">
        {canWork && (
          <>
            <button type="button" className={ACTION} disabled={busy} onClick={() => void copyLink()}>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              Copy link
            </button>
            <button type="button" className={ACTION} disabled={busy} onClick={() => void emailLink()}>
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              Email link
            </button>
            {form.status === "not_started" ? (
              <ConvertToApplicationButton
                applicationId={applicationId}
                label="Turn into Application"
                variant="subtle"
                size="sm"
              />
            ) : form.status !== "submitted" ? (
              <Link
                href={`/families/${familyId}/application-form/${applicationId}`}
                className={ACTION}
              >
                <PenLine className="w-3.5 h-3.5" aria-hidden="true" />
                Fill in for the family
              </Link>
            ) : null}
          </>
        )}
        {form.status !== "not_started" && (
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            aria-expanded={Boolean(answers)}
            onClick={() => void toggleAnswers()}
          >
            <ClipboardList className="w-3.5 h-3.5" aria-hidden="true" />
            {answers ? "Hide answers" : "View answers"}
          </button>
        )}
        {canWork && form.status === "submitted" && (
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={() => setConfirming("reopen")}
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reopen for changes
          </button>
        )}
        {canEdit && form.linkExpiresAt && (
          <button
            type="button"
            className={ACTION}
            disabled={busy}
            onClick={() => setConfirming("turn-off")}
          >
            <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
            Turn off link
          </button>
        )}
      </div>

      {confirming && (
        <div className="rounded-[8px] bg-[#F5F5F7] p-3 flex flex-col gap-2 text-[13px]">
          <span>
            {confirming === "turn-off"
              ? "Turn off this link? Anyone who has it will no longer be able to open the form."
              : "Let the family change the answers they sent? The stage stays where it is, and they need to send the form again."}
          </span>
          <div className="flex gap-4">
            <button type="button" className={ACTION} disabled={busy} onClick={() => void confirm()}>
              {confirming === "turn-off" ? "Turn off the link" : "Reopen the form"}
            </button>
            <button type="button" className={ACTION} onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <p role="status" className="m-0 text-[12px] text-[#17613F]">
        {notice}
      </p>
      {visibleLink && (
        <input
          readOnly
          aria-label="Link to the application form"
          value={visibleLink}
          onFocus={(e) => e.target.select()}
          className="w-full min-h-[40px] px-2.5 rounded-[8px] border border-[#777777] text-[12px]"
        />
      )}
      {error && (
        <p role="alert" className="m-0 text-[12px] text-[#C4251D]">
          {error}
        </p>
      )}

      {answers && (
        <dl className="m-0 mt-1 rounded-[8px] bg-[#F5F5F7] p-3 flex flex-col gap-2 text-[13px]">
          {answers.rows.filter((a) => a.value).map((a) => (
            <div key={a.key} className="flex flex-col">
              <dt className="text-[12px] text-[#777777]">{a.label}</dt>
              <dd className="m-0 text-[#1D1D1F] break-words">{a.value}</dd>
            </div>
          ))}
          {answers.declaredBy && (
            <div className="flex flex-col">
              <dt className="text-[12px] text-[#777777]">Agreed and sent in the name of</dt>
              <dd className="m-0 text-[#1D1D1F]">{answers.declaredBy}</dd>
            </div>
          )}
          <div className="flex flex-col pt-2 border-t border-[#E8E8ED]">
            <dt className="text-[12px] text-[#777777]">Religion and health</dt>
            <dd className="m-0 text-[#1D1D1F]">
              {!answers.hasReligionHealth
                ? "Not given"
                : !canEdit
                  ? "Given. Only the family's officer and the Head of Admissions can open it."
                  : religionHealth
                    ? religionHealth.map((a) => (
                        <p key={a.key} className="m-0 mt-1 break-words">
                          <span className="text-[12px] text-[#777777]">{a.label}</span>
                          <br />
                          {a.value || "Not answered"}
                        </p>
                      ))
                    : (
                        <button
                          type="button"
                          className={ACTION}
                          disabled={busy}
                          onClick={() => void showReligionHealth()}
                        >
                          Show (this is logged)
                        </button>
                      )}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
