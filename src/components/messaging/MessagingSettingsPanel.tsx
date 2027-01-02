"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Paperclip } from "lucide-react";
import { SequencesSettingsPanel } from "./SequencesSettingsPanel";
import { WeeklyDigestCard } from "./WeeklyDigestCard";

interface TemplateRow {
  id: string;
  slug: string;
  name: string;
  language: "en" | "sw";
  category: "service" | "marketing";
  version: number;
  subject: string;
  body: string;
  approvalStatus: "awaiting_approval" | "approved" | "archived";
  isActive: boolean;
}

interface QuietHoursCfg {
  start: string;
  end: string;
  pauseOnHolidays: boolean;
  pauseOnSundays: boolean;
}

interface DeliveryStatus {
  appEnv: string;
  configuredProvider: string;
  effectiveMode: "outbox" | "live";
  fromAddress?: string;
  fromName?: string;
  reason: string;
}

interface OutboxEntry {
  id: string;
  toEmail: string;
  fromEmail: string;
  subject: string;
  bodyText: string;
  attachmentDocumentId: string | null;
  attachmentFilename: string | null;
  attachmentBytes: number | null;
  stopUrl: string | null;
  rfcMessageId?: string | null;
  createdAt: string;
}

interface InboundSyncStatus {
  appEnv: string;
  provider: string;
  receivingEnabled?: boolean;
  simulationEnabled: boolean;
  state: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    consecutiveFailures: number;
    lastError: string | null;
  } | null;
  counts: {
    needsMatching: number;
    filtered: number;
    failed: number;
    totalActionable: number;
  };
}

export function MessagingSettingsPanel() {
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [quietHours, setQuietHours] = useState<QuietHoursCfg>({
    start: "21:00",
    end: "07:00",
    pauseOnHolidays: true,
    pauseOnSundays: false,
  });
  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus | null>(null);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [outboxLoaded, setOutboxLoaded] = useState(false);
  const [inboundStatus, setInboundStatus] = useState<InboundSyncStatus | null>(null);
  const [simFromEmail, setSimFromEmail] = useState("parent.test@example.invalid");
  const [simFromName, setSimFromName] = useState("Grace Wanjiku");
  const [simSubject, setSimSubject] = useState("Enquiry for Grade 1, Term 2 2027");
  const [simBody, setSimBody] = useState("Hello, I would like to ask about spaces for Grade 1.");
  const [simInReplyTo, setSimInReplyTo] = useState("");
  const [simBounceRecipient, setSimBounceRecipient] = useState("parent.test@example.invalid");
  const [simPreset, setSimPreset] = useState<
    | "normal"
    | "ooo"
    | "noreply"
    | "bad"
    | "att_pdf"
    | "att_large"
    | "att_word"
    | "att_heic"
    | "stop_en"
    | "stop_sw"
    | "stop_hint"
    | "bounce_hard"
    | "bounce_522"
    | "bounce_4xx"
    | "bounce_57x"
  >("normal");
  const [simFeedback, setSimFeedback] = useState<{
    tone: "ok" | "err";
    text: string;
    href?: string;
    linkLabel?: string;
  } | null>(null);
  const [editingTpl, setEditingTpl] = useState<TemplateRow | null>(null);
  const [editSubject, setEditSubject] = useState("");
  const [editBody, setEditBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [tRes, qRes, oRes, iRes] = await Promise.all([
      fetch("/api/templates?activeOnly=1"),
      fetch("/api/settings/quiet-hours"),
      fetch("/api/settings/outbox"),
      fetch("/api/inbound-emails/simulate"),
    ]);
    if (tRes.ok) {
      const tj = await tRes.json();
      setTemplates(tj.templates ?? []);
    }
    if (qRes.ok) {
      const qj = await qRes.json();
      if (qj.quietHours) setQuietHours(qj.quietHours);
      if (qj.deliveryStatus) setDeliveryStatus(qj.deliveryStatus);
    }
    if (oRes.ok) {
      const oj = await oRes.json();
      setOutbox(oj.entries ?? []);
    }
    setOutboxLoaded(true);
    if (iRes.ok) {
      const ij = await iRes.json();
      setInboundStatus(ij);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function saveQuietHours() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/settings/quiet-hours", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(quietHours),
      });
      if (res.ok) setMsg("Quiet hours saved.");
    } finally {
      setBusy(false);
    }
  }

  async function approveTemplate(id: string, status: "approved" | "awaiting_approval") {
    setBusy(true);
    setMsg(null);
    setErrMsg(null);
    try {
      const res = await fetch(`/api/templates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalStatus: status }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg(status === "approved" ? "Template marked as approved." : "Template returned to awaiting approval.");
        await loadAll();
      } else {
        setErrMsg(json.error ?? "Could not update template approval status.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveTemplateNewVersion() {
    if (!editingTpl) return;
    setBusy(true);
    setMsg(null);
    setErrMsg(null);
    try {
      const res = await fetch(`/api/templates/${editingTpl.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: editSubject, body: editBody }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setEditingTpl(null);
        setMsg("Saved as a new template version (awaiting school approval).");
        await loadAll();
      } else {
        setErrMsg(json.error ?? "Could not save template.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {msg && (
        <div role="status" className="rounded-[8px] bg-[#E6F4EC] px-4 py-2.5 text-[13px] text-[#17613F]">
          {msg}
        </div>
      )}
      {errMsg && (
        <div role="alert" className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-4 py-2.5 text-[13px] text-[#C4251D]">
          {errMsg}
        </div>
      )}

      {/* Email Delivery Mode & Quiet Hours */}
      <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-4">
        <div>
          <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
            Email delivery &amp; quiet hours
          </h2>
          {deliveryStatus && (
            <>
              <p className="m-0 mt-1 text-[13px] text-[#777777]">
                Environment: <strong className="text-[#1D1D1F]">{deliveryStatus.appEnv}</strong> ·
                Mode:{" "}
                <strong className="text-[#2457C5]">
                  {deliveryStatus.effectiveMode === "outbox" ? "Test outbox (safe)" : "Live"}
                </strong>{" "}
                — {deliveryStatus.reason}
              </p>
              {deliveryStatus.fromAddress && (
                <p className="m-0 mt-0.5 text-[12px] text-[#777777]">
                  Sender:{" "}
                  <strong className="text-[#1D1D1F]">
                    {deliveryStatus.fromName ? `${deliveryStatus.fromName} <${deliveryStatus.fromAddress}>` : deliveryStatus.fromAddress}
                  </strong>
                </p>
              )}
              {inboundStatus && (
                <div className="mt-3 rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] px-3.5 py-2.5 text-[12px] text-[#777777] flex flex-col gap-1">
                  <div>
                    Sending mode:{" "}
                    <strong className="text-[#1D1D1F]">
                      {deliveryStatus.effectiveMode === "live"
                        ? "Live (tester emails only)"
                        : "Test outbox (safe)"}
                    </strong>
                  </div>
                  <div>
                    Receiving:{" "}
                    <strong
                      className={
                        inboundStatus.receivingEnabled ? "text-[#17613F]" : "text-[#777777]"
                      }
                    >
                      {inboundStatus.receivingEnabled
                        ? "On (read-only)"
                        : inboundStatus.provider === "imap"
                          ? "Off (IMAP credentials not set)"
                          : "Off (fake inbox)"}
                    </strong>
                  </div>
                  <div>
                    Last successful check:{" "}
                    <strong className="text-[#1D1D1F]">
                      {inboundStatus.state?.lastSuccessAt
                        ? new Date(inboundStatus.state.lastSuccessAt).toLocaleString("en-KE", {
                            timeZone: "Africa/Nairobi",
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                            hour12: true,
                          })
                        : "Not checked yet"}
                    </strong>
                  </div>
                  <div>
                    Last error:{" "}
                    {inboundStatus.state?.lastError ? (
                      <strong className="text-[#C4251D]">{inboundStatus.state.lastError}</strong>
                    ) : (
                      <strong className="text-[#17613F]">None</strong>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-[520px]">
          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Quiet hours start (Nairobi)
            <input
              type="time"
              value={quietHours.start}
              onChange={(e) => setQuietHours((p) => ({ ...p, start: e.target.value }))}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Quiet hours end (Nairobi)
            <input
              type="time"
              value={quietHours.end}
              onChange={(e) => setQuietHours((p) => ({ ...p, end: e.target.value }))}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] px-3 text-[14px]"
            />
          </label>
        </div>

        <div className="flex flex-col gap-2">
          <label className="inline-flex items-center gap-2.5 min-h-[38px] text-[13px] text-[#1D1D1F] cursor-pointer">
            <input
              type="checkbox"
              checked={quietHours.pauseOnHolidays}
              onChange={(e) => setQuietHours((p) => ({ ...p, pauseOnHolidays: e.target.checked }))}
              className="w-5 h-5 accent-[#2457C5]"
            />
            Pause sending on Kenyan public holidays
          </label>
          <label className="inline-flex items-center gap-2.5 min-h-[38px] text-[13px] text-[#1D1D1F] cursor-pointer">
            <input
              type="checkbox"
              checked={quietHours.pauseOnSundays}
              onChange={(e) => setQuietHours((p) => ({ ...p, pauseOnSundays: e.target.checked }))}
              className="w-5 h-5 accent-[#2457C5]"
            />
            Pause sending on Sundays
          </label>
        </div>

        <div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveQuietHours()}
            className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-60 cursor-pointer"
          >
            Save quiet hours
          </button>
        </div>
      </section>

      {/* Versioned Templates */}
      <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-3">
        <div>
          <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
            Message templates (English &amp; Kiswahili)
          </h2>
          <p className="m-0 mt-0.5 text-[13px] text-[#777777]">
            Editing creates a new version. Unapproved templates can only be sent to the test outbox.
          </p>
        </div>

        {editingTpl && (
          <div className="rounded-[10px] border border-[#C7D7F5] bg-[#FAFAFC] p-4 flex flex-col gap-3">
            <div className="text-[14px] font-semibold text-[#1D1D1F]">
              New version for {editingTpl.name} ({editingTpl.language === "sw" ? "Kiswahili" : "English"})
            </div>
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Subject
              <input
                type="text"
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Body
              <textarea
                rows={6}
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                className="rounded-[10px] border border-[#D2D2DA] bg-white p-3 text-[14px] leading-[22px]"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveTemplateNewVersion()}
                className="min-h-[44px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white cursor-pointer"
              >
                Save as v{editingTpl.version + 1}
              </button>
              <button
                type="button"
                onClick={() => setEditingTpl(null)}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-[#E8E8ED]">
          {templates.map((t) => (
            <div key={t.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[#1D1D1F]">
                  {t.name}{" "}
                  <span className="font-normal text-[#777777]">
                    · v{t.version} · {t.language === "sw" ? "Kiswahili" : "English"} ·{" "}
                    <span className="capitalize">{t.category}</span>
                  </span>
                </div>
                <div className="text-[12px] text-[#777777] truncate max-w-[560px]">
                  {t.subject}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-[6px] px-2.5 py-1 text-[12px] font-medium ${
                    t.approvalStatus === "approved"
                      ? "bg-[#E6F4EC] text-[#17613F]"
                      : "bg-[#EDF2FC] text-[#2457C5]"
                  }`}
                >
                  {t.approvalStatus === "approved" ? "Approved" : "Awaiting school approval"}
                </span>
                {t.approvalStatus !== "approved" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void approveTemplate(t.id, "approved")}
                    className="min-h-[36px] rounded-[8px] bg-[#17613F] px-3 text-[12px] font-medium text-white cursor-pointer"
                  >
                    Approve
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setEditingTpl(t);
                    setEditSubject(t.subject);
                    setEditBody(t.body);
                  }}
                  className="min-h-[36px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                >
                  Edit
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Milestone 6b-2: Follow-up sequences (COM-07) directly under Message templates */}
      <SequencesSettingsPanel />
      <WeeklyDigestCard />

      {/* Test Outbox (Super Admin & Head of Admissions only; pruned after 30 days) */}
      <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-3">
        <div>
          <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
            Test outbox ({outbox.length})
          </h2>
          <p className="m-0 mt-0.5 text-[13px] text-[#777777]">
            Captured emails in test mode. Entries are deleted automatically after 30 days.
          </p>
        </div>

        {!outboxLoaded ? (
          <p className="m-0 text-[13px] text-[#777777]">Loading...</p>
        ) : outbox.length === 0 ? (
          <p className="m-0 text-[13px] text-[#777777]">No emails captured yet.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {outbox.map((e) => (
              <div
                key={e.id}
                className="rounded-[10px] border border-[#E8E8ED] bg-[#FAFAFC] p-3.5 text-[13px] leading-[20px] flex flex-col gap-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-[#1D1D1F]">{e.subject}</strong>
                  <span className="text-[12px] text-[#777777]">
                    To: {e.toEmail} ·{" "}
                    {new Date(e.createdAt).toLocaleString("en-KE", {
                      timeZone: "Africa/Nairobi",
                      day: "numeric",
                      month: "short",
                      hour: "numeric",
                      minute: "2-digit",
                      hour12: true,
                    })}
                  </span>
                </div>
                <div className="whitespace-pre-wrap text-[#1D1D1F] max-h-[160px] overflow-y-auto">
                  {e.bodyText}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[12px] pt-1">
                  {e.attachmentDocumentId && (
                    <a
                      href={`/api/documents/${e.attachmentDocumentId}/file`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-[#2457C5] underline"
                    >
                      <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                      {e.attachmentFilename ?? "Attachment"}
                      {e.attachmentBytes ? ` (${Math.round(e.attachmentBytes / 1024)} KB)` : ""}
                    </a>
                  )}
                  {e.stopUrl && (
                    <a
                      href={e.stopUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-[#2457C5] underline"
                    >
                      Open stop link
                    </a>
                  )}
                  {e.rfcMessageId && (
                    <span className="text-[11px] text-[#777777] font-mono break-all">
                      Message-ID: {e.rfcMessageId}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Incoming Email (Fake Inbox) — local & staging only (hidden in production, Item 16) */}
      {inboundStatus && (
        <section className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold text-[#1D1D1F]">
                Incoming email ({inboundStatus.provider === "fake" ? "Fake inbox" : inboundStatus.provider})
              </h2>
              <p className="m-0 mt-0.5 text-[13px] text-[#777777]">
                Needs matching: <strong>{inboundStatus.counts.needsMatching}</strong> · Filtered:{" "}
                <strong>{inboundStatus.counts.filtered}</strong> · Could not be read:{" "}
                <strong>{inboundStatus.counts.failed}</strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href="/emails-to-sort"
                className="inline-flex min-h-[38px] items-center rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
              >
                Open Emails to sort
              </a>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setMsg(null);
                  setErrMsg(null);
                  try {
                    const res = await fetch("/api/inbound-emails/simulate", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "sync_now" }),
                    });
                    const j = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      setErrMsg(j.error ?? "Sync failed.");
                    } else {
                      setMsg(
                        `Inbound sync ran: fetched ${j.syncResult?.fetched ?? 0}, threaded ${j.syncResult?.threaded ?? 0}, new enquiries ${j.syncResult?.newEnquiries ?? 0}, needs matching ${j.syncResult?.needsMatching ?? 0}, filtered ${j.syncResult?.filtered ?? 0}.`
                      );
                      await loadAll();
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
                className="min-h-[38px] rounded-[8px] border border-[#2457C5] bg-white px-3 text-[13px] font-medium text-[#2457C5] cursor-pointer"
              >
                Run sync now
              </button>
            </div>
          </div>

          <p className="m-0 text-[12px] text-[#777777]">
            Note on privacy: removing sensitive text from an incoming email in PREMIUM EDUCATIONAL INSTITUTION CRM scrubs it from PREMIUM EDUCATIONAL INSTITUTION CRM records, tasks, alerts, and previews, while the original email remains in the school&apos;s own mailbox.
          </p>

          {inboundStatus.simulationEnabled && (
            <form
              onSubmit={async (ev) => {
                ev.preventDefault();
                setBusy(true);
                setSimFeedback(null);
                const headers: Record<string, string> = {};
                const attachments: Array<{
                  filename: string;
                  mimeType: string;
                  contentBase64: string;
                  sizeBytes?: number;
                }> = [];

                let fromEmail = simFromEmail;
                let fromName = simFromName;
                let subject = simSubject;
                let bodyText = simBody;

                if (simPreset === "ooo") {
                  headers["Auto-Submitted"] = "auto-replied";
                } else if (simPreset === "bad") {
                  headers["X-Simulate-Error"] = "Simulated unreadable MIME payload";
                } else if (simPreset === "noreply") {
                  fromEmail = "no-reply@example.invalid";
                } else if (simPreset === "att_pdf") {
                  const samplePdf = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";
                  attachments.push({
                    filename: "birth-certificate-sample.pdf",
                    mimeType: "application/pdf",
                    contentBase64: btoa(samplePdf),
                  });
                } else if (simPreset === "att_large") {
                  const samplePdf = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";
                  attachments.push({
                    filename: "huge-scan.pdf",
                    mimeType: "application/pdf",
                    contentBase64: btoa(samplePdf),
                    sizeBytes: 12 * 1024 * 1024,
                  });
                } else if (simPreset === "att_word") {
                  attachments.push({
                    filename: "student-report.docx",
                    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    contentBase64: btoa("PK\x03\x04fake-word-docx-content"),
                  });
                } else if (simPreset === "att_heic") {
                  attachments.push({
                    filename: "IMG_1024.HEIC",
                    mimeType: "image/heic",
                    contentBase64: btoa("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heic"),
                  });
                } else if (
                  simPreset === "bounce_hard" ||
                  simPreset === "bounce_522" ||
                  simPreset === "bounce_4xx" ||
                  simPreset === "bounce_57x"
                ) {
                  fromEmail = "mailer-daemon@example.invalid";
                  fromName = "Mail Delivery Subsystem";
                  headers["X-Failed-Recipients"] = simBounceRecipient.trim();
                  if (simPreset === "bounce_hard") headers["X-Bounce-Code"] = "5.1.1";
                  if (simPreset === "bounce_522") headers["X-Bounce-Code"] = "5.2.2";
                  if (simPreset === "bounce_4xx") headers["X-Bounce-Code"] = "4.2.2";
                  if (simPreset === "bounce_57x") headers["X-Bounce-Code"] = "5.7.1";
                }

                try {
                  const res = await fetch("/api/inbound-emails/simulate", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      fromEmail,
                      fromName,
                      subject,
                      bodyText,
                      inReplyTo: simInReplyTo.trim() || null,
                      headers,
                      attachments,
                      runSyncNow: true,
                    }),
                  });
                  const j = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    setSimFeedback({ tone: "err", text: j.error ?? "Could not simulate email." });
                  } else {
                    const dest = j.destination;
                    setSimFeedback({
                      tone: "ok",
                      text:
                        dest?.label ??
                        `Processed (threaded: ${j.syncResult?.threaded ?? 0}, new enquiry: ${j.syncResult?.newEnquiries ?? 0}, needs matching: ${j.syncResult?.needsMatching ?? 0}, filtered: ${j.syncResult?.filtered ?? 0}).`,
                      href: dest?.href,
                      linkLabel: dest?.familyId ? "Open family record" : "Open destination",
                    });
                    await loadAll();
                  }
                } finally {
                  setBusy(false);
                }
              }}
              className="rounded-[10px] border border-[#D2D2DA] bg-[#FAFAFC] p-4 flex flex-col gap-3"
            >
              <div className="text-[14px] font-semibold text-[#1D1D1F]">
                Simulate incoming email (local &amp; staging only)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { k: "normal", label: "Normal email" },
                    { k: "ooo", label: "Out-of-office" },
                    { k: "noreply", label: "No-reply notice" },
                    { k: "bad", label: "Unreadable (error)" },
                    { k: "att_pdf", label: "PDF attachment" },
                    { k: "att_large", label: "Attachment >10 MB" },
                    { k: "att_word", label: "Word file (.docx)" },
                    { k: "att_heic", label: "iPhone HEIC photo" },
                    { k: "stop_en", label: "Stop word (EN)" },
                    { k: "stop_sw", label: "Stop word (SW)" },
                    { k: "stop_hint", label: "Sentence with 'stop'" },
                    { k: "bounce_hard", label: "Hard bounce (5.1.1)" },
                    { k: "bounce_522", label: "Mailbox full (5.2.2)" },
                    { k: "bounce_4xx", label: "Temp bounce (4.2.2)" },
                    { k: "bounce_57x", label: "Sender policy (5.7.1)" },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.k}
                    type="button"
                    onClick={() => {
                      setSimPreset(p.k);
                      if (p.k === "stop_en") {
                        setSimSubject("Re: Admissions");
                        setSimBody("STOP");
                      } else if (p.k === "stop_sw") {
                        setSimSubject("Re: Admissions");
                        setSimBody("ACHA");
                      } else if (p.k === "stop_hint") {
                        setSimSubject("Question about bus route");
                        setSimBody("Hello, does the school bus stop near Karen?");
                      } else if (p.k === "bounce_hard") {
                        setSimSubject("Delivery Status Notification (Failure)");
                        setSimBody("Status: 5.1.1 User unknown. The address does not exist.");
                      } else if (p.k === "bounce_522") {
                        setSimSubject("Delivery Status Notification (Mailbox Full)");
                        setSimBody("Status: 5.2.2 Mailbox full / over quota.");
                      } else if (p.k === "bounce_4xx") {
                        setSimSubject("Delivery Status Notification (Temporary Delay)");
                        setSimBody("Status: 4.2.2 Temporary delivery delay, try again later.");
                      } else if (p.k === "bounce_57x") {
                        setSimSubject("Delivery Status Notification (Policy)");
                        setSimBody("Status: 5.7.1 Message rejected due to SPF/DMARC policy.");
                      } else if (p.k === "att_pdf" || p.k === "att_large" || p.k === "att_word" || p.k === "att_heic") {
                        setSimSubject("Documents for admissions");
                        setSimBody("Please find the attached document for our child.");
                      }
                    }}
                    className={`min-h-[32px] rounded-[6px] px-2.5 text-[12px] font-medium cursor-pointer ${
                      simPreset === p.k
                        ? "bg-[#2457C5] text-white"
                        : "border border-[#D2D2DA] bg-white text-[#1D1D1F]"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {(simPreset === "bounce_hard" ||
                simPreset === "bounce_522" ||
                simPreset === "bounce_4xx" ||
                simPreset === "bounce_57x") && (
                <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                  Failed recipient email (must match a sent email in Test outbox)
                  <input
                    type="email"
                    required
                    value={simBounceRecipient}
                    onChange={(e) => setSimBounceRecipient(e.target.value)}
                    className="min-h-[42px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
                  />
                </label>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                  From email
                  <input
                    type="email"
                    required
                    value={
                      simPreset === "noreply"
                        ? "no-reply@example.invalid"
                        : simPreset.startsWith("bounce_")
                          ? "mailer-daemon@example.invalid"
                          : simFromEmail
                    }
                    disabled={simPreset === "noreply" || simPreset.startsWith("bounce_")}
                    onChange={(e) => setSimFromEmail(e.target.value)}
                    className="min-h-[42px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                  From name
                  <input
                    type="text"
                    value={simFromName}
                    onChange={(e) => setSimFromName(e.target.value)}
                    className="min-h-[42px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                  Subject
                  <input
                    type="text"
                    required
                    value={simSubject}
                    onChange={(e) => setSimSubject(e.target.value)}
                    className="min-h-[42px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                  In-Reply-To / Original Message-ID (optional)
                  <input
                    type="text"
                    placeholder="Paste Message-ID from Test outbox"
                    value={simInReplyTo}
                    onChange={(e) => setSimInReplyTo(e.target.value)}
                    className="min-h-[42px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-mono"
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                Plain-text body
                <textarea
                  rows={3}
                  value={simBody}
                  onChange={(e) => setSimBody(e.target.value)}
                  className="rounded-[10px] border border-[#D2D2DA] bg-white p-3 text-[14px]"
                />
              </label>
              {/* Part 1 #10: Show result right beside the button with a direct link */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[42px] rounded-[8px] bg-[#2457C5] px-4 text-[14px] font-medium text-white hover:bg-[#102D6B] disabled:opacity-60 cursor-pointer"
                >
                  {busy ? "Simulating..." : "Send to fake inbox & sync"}
                </button>
                {simFeedback && (
                  <div
                    role={simFeedback.tone === "err" ? "alert" : "status"}
                    className={`rounded-[8px] px-3 py-2 text-[13px] flex flex-wrap items-center gap-2 ${
                      simFeedback.tone === "err"
                        ? "border border-[#F3C4C0] bg-[#FDECEA] text-[#C4251D]"
                        : "border border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F]"
                    }`}
                  >
                    <span>{simFeedback.text}</span>
                    {simFeedback.href && (
                      <Link
                        href={simFeedback.href}
                        className="font-semibold underline text-[#2457C5]"
                      >
                        {simFeedback.linkLabel ?? "Open"}
                      </Link>
                    )}
                  </div>
                )}
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
