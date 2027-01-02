"use client";

import { useEffect, useState } from "react";

interface GuardianOption {
  id: string;
  name: string;
  email: string | null;
  preferredLanguage: string;
  optedOutAll: boolean;
  hasMarketingConsent: boolean;
}

interface ChildAppOption {
  applicationId: string;
  childName: string;
  reference: string;
  stage?: string;
  offerExpiresAt?: string | null;
  offerLapsedAt?: string | null;
  hasOfferLetter?: boolean;
  hasUpcomingVisit?: boolean;
}

interface TemplateOption {
  id: string;
  slug: string;
  name: string;
  language: "en" | "sw";
  category: "service" | "marketing";
  version: number;
  subject: string;
  body: string;
  approvalStatus: string;
}

export interface ReplyToInboundContext {
  inboundEmailId: string;
  subject: string;
  fromEmail: string;
  fromName: string | null;
  rfcMessageId: string | null;
  referencesHeader?: string[];
  senderNotOnRecord: boolean;
  applicationId?: string | null;
}

export function WriteMessagePanel({
  familyId,
  guardians,
  applications,
  replyTo = null,
  onAddSenderAddress,
  onSaved,
  onClose,
}: {
  familyId: string;
  guardians: GuardianOption[];
  applications: ChildAppOption[];
  replyTo?: ReplyToInboundContext | null;
  onAddSenderAddress?: (fromEmail: string, fromName: string | null) => void;
  onSaved: () => Promise<void> | void;
  onClose: () => void;
}) {
  const matchedReplyGuardian = replyTo
    ? guardians.find(
        (g) => g.email && g.email.trim().toLowerCase() === replyTo.fromEmail.trim().toLowerCase()
      )
    : null;
  const defaultReplySubject = replyTo
    ? /^re:/i.test(replyTo.subject.trim())
      ? replyTo.subject.trim()
      : `Re: ${replyTo.subject.trim()}`
    : "";

  const [guardianId, setGuardianId] = useState(
    matchedReplyGuardian?.id ?? guardians[0]?.id ?? ""
  );
  const [applicationId, setApplicationId] = useState(
    replyTo?.applicationId ?? applications[0]?.applicationId ?? ""
  );
  const selectedGuardian = guardians.find((g) => g.id === guardianId) ?? guardians[0];
  const [language, setLanguage] = useState<"en" | "sw">(
    selectedGuardian?.preferredLanguage === "sw" ? "sw" : "en"
  );
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [category, setCategory] = useState<"service" | "marketing">("service");
  const [subject, setSubject] = useState(defaultReplySubject);
  const [body, setBody] = useState("");
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/templates?activeOnly=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.templates) setTemplates(j.templates);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedGuardian) {
      setLanguage(selectedGuardian.preferredLanguage === "sw" ? "sw" : "en");
    }
  }, [selectedGuardian]);

  const selectedApp = applications.find((a) => a.applicationId === applicationId) ?? null;
  const hasActiveOffer = Boolean(
    selectedApp &&
      selectedApp.stage === "offer_issued" &&
      !selectedApp.offerLapsedAt &&
      selectedApp.offerExpiresAt &&
      new Date(selectedApp.offerExpiresAt).getTime() > Date.now()
  );

  // Hide offer and visit templates when they do not apply to the selected child
  const langTemplates = templates.filter((t) => {
    if (t.language !== language) return false;
    if (t.slug === "offer_issued") {
      return hasActiveOffer && Boolean(selectedApp?.hasOfferLetter);
    }
    if (t.slug === "offer_reminder") {
      return hasActiveOffer;
    }
    if (t.slug === "visit_confirmation" || t.slug === "visit_reminder") {
      return Boolean(selectedApp?.hasUpcomingVisit);
    }
    return true;
  });

  async function applyTemplate(nextTplId: string) {
    setTemplateId(nextTplId);
    setError(null);
    setMissingFields([]);
    if (!nextTplId) return;
    const tpl = templates.find((t) => t.id === nextTplId);
    if (!tpl) return;
    setCategory(tpl.category);

    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "preview",
        familyId,
        guardianId,
        applicationId: applicationId || null,
        templateId: tpl.id,
        language: tpl.language,
      }),
    });
    if (res.ok) {
      const j = await res.json();
      setSubject(j.preview?.subject ?? tpl.subject);
      setBody(j.preview?.bodyText ?? tpl.body);
      setMissingFields(j.preview?.missingFields ?? []);
    } else {
      setSubject(tpl.subject);
      setBody(tpl.body);
    }
  }

  async function handleSaveToQueue(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          familyId,
          guardianId,
          applicationId: applicationId || null,
          templateId: templateId || null,
          language,
          category,
          subject,
          body,
          replyToInboundEmailId: replyTo?.inboundEmailId ?? null,
          inReplyTo: replyTo?.rfcMessageId ?? null,
          referencesHeader: replyTo
            ? [
                ...(replyTo.referencesHeader ?? []),
                ...(replyTo.rfcMessageId ? [replyTo.rfcMessageId] : []),
              ]
                .filter(Boolean)
                .join(" ") || null
            : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save draft to the release queue.");
        return;
      }
      await onSaved();
      onClose();
    } catch {
      setError("Network error. What you typed is still here — please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCallTask() {
    if (!applicationId || !selectedGuardian) return;
    setBusy(true);
    setError(null);
    try {
      const dueAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      const res = await fetch(`/api/families/${familyId}/next-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          applicationId,
          type: "call",
          title: `Call ${selectedGuardian.name} (no email on file)`,
          dueAt,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Could not create call task.");
        return;
      }
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  if (!selectedGuardian) return null;

  return (
    <section className="rounded-[12px] border border-[#C7D7F5] bg-white p-5 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="m-0 text-[16px] font-semibold text-[#1D1D1F]">
            {replyTo ? "Reply to parent email" : "Write a message"}
          </h3>
          <p className="m-0 text-[12px] text-[#777777]">
            Saves to the release queue. Nothing is sent until a person releases it.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] cursor-pointer"
        >
          Close
        </button>
      </div>

      {replyTo && (replyTo.senderNotOnRecord || !matchedReplyGuardian) && (
        <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3.5 py-2.5 text-[13px] text-[#2457C5] flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>{replyTo.fromEmail}</strong> is not saved on any guardian of this family. Choose an existing guardian below, or add this address explicitly first.
          </div>
          {onAddSenderAddress && (
            <button
              type="button"
              onClick={() => onAddSenderAddress(replyTo.fromEmail, replyTo.fromName)}
              className="min-h-[34px] rounded-[6px] border border-[#2457C5] bg-white px-3 text-[12px] font-medium text-[#2457C5] cursor-pointer"
            >
              Add {replyTo.fromEmail} to family
            </button>
          )}
        </div>
      )}

      {selectedGuardian.optedOutAll ? (
        <div
          role="alert"
          className="rounded-[10px] border border-[#F3C4C0] bg-[#FDECEA] p-4 text-[13px] text-[#C4251D]"
        >
          <strong>{selectedGuardian.name}</strong> has stopped all messages. No email can be
          drafted or sent.
        </div>
      ) : !selectedGuardian.email ? (
        <div className="rounded-[10px] border border-[#C7D7F5] bg-[#EDF2FC] p-4 text-[13px] text-[#2457C5] flex flex-col gap-3">
          <p className="m-0">
            No email address is on file for <strong>{selectedGuardian.name}</strong>. Add an email
            on their guardian details, or create a call task instead.
          </p>
          <div>
            <button
              type="button"
              disabled={busy || !applicationId}
              onClick={() => void handleCreateCallTask()}
              className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white cursor-pointer"
            >
              Create call task instead
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSaveToQueue(e)} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Recipient
              <select
                value={guardianId}
                onChange={(e) => setGuardianId(e.target.value)}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
              >
                {guardians.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} {g.email ? `(${g.email})` : "(No email)"}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Child
              <select
                value={applicationId}
                onChange={(e) => {
                  setApplicationId(e.target.value);
                  setTemplateId("");
                }}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
              >
                {applications.map((a) => (
                  <option key={a.applicationId} value={a.applicationId}>
                    {a.childName} ({a.reference})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Language
              <select
                value={language}
                onChange={(e) => {
                  setLanguage(e.target.value === "sw" ? "sw" : "en");
                  setTemplateId("");
                }}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
              >
                <option value="en">English</option>
                <option value="sw">Kiswahili</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Template
            <select
              value={templateId}
              onChange={(e) => void applyTemplate(e.target.value)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
            >
              <option value="">Write without a template</option>
              {langTemplates.map((t) => {
                const blockedMkt = t.category === "marketing" && !selectedGuardian.hasMarketingConsent;
                return (
                  <option key={t.id} value={t.id} disabled={blockedMkt}>
                    {t.name} (v{t.version}, {t.category})
                    {blockedMkt ? " — needs school-news consent" : ""}
                  </option>
                );
              })}
            </select>
          </label>

          {missingFields.length > 0 && (
            <div className="rounded-[8px] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5]">
              Missing fields: <strong>{missingFields.join(", ")}</strong>. Fill them in before
              releasing.
            </div>
          )}

          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Subject
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
            />
          </label>

          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Message
            <textarea
              rows={6}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="rounded-[10px] border border-[#D2D2DA] bg-white p-3 text-[14px] leading-[22px]"
            />
          </label>

          {error && (
            <div
              role="alert"
              className="rounded-[8px] bg-[#FDECEA] px-3 py-2 text-[13px] text-[#C4251D]"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Saving..." : "Save to release queue"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
