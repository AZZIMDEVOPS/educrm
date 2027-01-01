"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Eye, Mail, Send, XCircle } from "lucide-react";
import { Button, Card, Input, Select, Skeleton, StatusPill } from "@/components/ui/primitives";
import { FAMILY_FLAGS, type FamilyFlagKey } from "@/lib/family-flags";
import { formatDateTimeNairobi } from "@/lib/format";

interface BulkMeta {
  intakes: Array<{ id: string; name: string }>;
  sections: Array<{ id: string; name: string }>;
  grades: Array<{ id: string; name: string; sectionId: string }>;
  tags: string[];
  templates: Array<{
    key: string;
    name: string;
    category: "service" | "marketing";
    languages: Array<"en" | "sw">;
    enApproved: boolean;
    swApproved: boolean;
  }>;
  batchSize: number;
}

interface BulkPreview {
  templateKey: string;
  templateName: string;
  category: "service" | "marketing";
  allUsedTemplatesApproved: boolean;
  recipientCount: number;
  excludedTotal: number;
  excludedByReason: Record<string, number>;
  samplePreviews: Array<{
    language: "en" | "sw";
    guardianName: string;
    email: string;
    familyName: string;
    childName: string;
    subject: string;
    body: string;
  }>;
  recipientsPreview: Array<{
    guardianName: string;
    email: string;
    language: "en" | "sw";
    familyName: string;
    childName: string;
  }>;
  deliveryMode: {
    effectiveMode: string;
    allowlistCount: number;
    productionLocked: boolean;
  };
}

interface BulkBatch {
  id: string;
  title: string;
  templateKey: string;
  category: "service" | "marketing";
  status: string;
  recipientCount: number;
  excludedSummary: Record<string, number>;
  counts: { sent: number; waiting: number; skipped: number; failed: number };
  createdByName: string | null;
  releasedByName: string | null;
  releasedAt: string | null;
  cancelledByName: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  completedAt: string | null;
  createdAt: string;
}

const STAGE_OPTIONS = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "qualified", label: "Qualified" },
  { value: "application_started", label: "Application started" },
  { value: "application_complete", label: "Application complete" },
  { value: "interview_assessment", label: "Interview or assessment" },
  { value: "offer_issued", label: "Offer issued" },
  { value: "accepted", label: "Accepted" },
  { value: "enrolled", label: "Enrolled" },
  { value: "waitlisted", label: "Waitlisted" },
  { value: "lost", label: "Lost" },
];

const CHANNEL_OPTIONS = [
  { value: "website", label: "Website form" },
  { value: "email", label: "Email" },
  { value: "telephone", label: "Telephone" },
  { value: "walk_in", label: "Walk-in" },
  { value: "open_day", label: "Open day" },
  { value: "qr_code", label: "QR code" },
  { value: "referral", label: "Parent referral" },
  { value: "social_media", label: "Social media" },
  { value: "other_manual", label: "Other (manual)" },
];

const EXCLUSION_LABELS: Record<string, string> = {
  merged_family: "Merged or inactive family",
  missing_email: "No email address on file",
  stopped: "Guardian stopped emails",
  bounced: "Bounced email address",
  no_marketing_consent: "No marketing consent",
  duplicate_address: "Duplicate email address (one email per address)",
  missing_template_language: "No template in guardian's language",
  unresolved_merge_fields: "Missing child name or other merge field",
};

function toggleInList<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

export function BulkEmailClient() {
  const [loading, setLoading] = useState(true);
  const [meta, setMeta] = useState<BulkMeta | null>(null);
  const [batches, setBatches] = useState<BulkBatch[]>([]);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Composer state
  const [title, setTitle] = useState("");
  const [templateKey, setTemplateKey] = useState("");
  const [intakeIds, setIntakeIds] = useState<string[]>([]);
  const [sectionIds, setSectionIds] = useState<string[]>([]);
  const [gradeIds, setGradeIds] = useState<string[]>([]);
  const [stages, setStages] = useState<string[]>([]);
  const [firstChannels, setFirstChannels] = useState<string[]>([]);
  const [familyFlags, setFamilyFlags] = useState<FamilyFlagKey[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [creating, setCreating] = useState(false);

  // Batch actions state
  const [releaseConfirmId, setReleaseConfirmId] = useState<string | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Batch size setting
  const [batchSizeDraft, setBatchSizeDraft] = useState("40");
  const [savingBatchSize, setSavingBatchSize] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/bulk-email");
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not load bulk email data." });
        return;
      }
      setMeta(data.meta ?? null);
      setBatches(data.batches ?? []);
      if (data.meta?.batchSize) {
        setBatchSizeDraft(String(data.meta.batchSize));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function currentFilters() {
    return {
      intakeIds,
      sectionIds,
      gradeIds,
      stages,
      firstChannels,
      familyFlags,
      tags: selectedTags,
    };
  }

  async function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    if (!templateKey) {
      setBanner({ type: "err", text: "Choose an email template first." });
      return;
    }
    setPreviewing(true);
    try {
      const res = await fetch("/api/bulk-email/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateKey, filters: currentFilters() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not preview audience." });
        return;
      }
      setPreview(data.preview);
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCreateDraft() {
    if (!preview || !templateKey) return;
    setBanner(null);
    setCreating(true);
    try {
      const res = await fetch("/api/bulk-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim() || preview.templateName,
          templateKey,
          filters: currentFilters(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not save bulk draft." });
        return;
      }
      setPreview(null);
      setTitle("");
      setBanner({
        type: "ok",
        text: `Draft created for ${data.batch.recipientCount} ${data.batch.recipientCount === 1 ? "family" : "families"}. Nothing has been sent yet — release it below when ready.`,
      });
      await loadData();
    } finally {
      setCreating(false);
    }
  }

  async function handleRelease(batch: BulkBatch) {
    setBanner(null);
    setReleasingId(batch.id);
    try {
      const res = await fetch(`/api/bulk-email/${batch.id}/release`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmedCount: batch.recipientCount }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not release bulk email." });
        return;
      }
      setReleaseConfirmId(null);
      setBanner({
        type: "ok",
        text: `Released "${batch.title}" for ${batch.recipientCount} ${batch.recipientCount === 1 ? "recipient" : "recipients"}. Emails will send in batches of ${meta?.batchSize ?? 40} on the 15-minute schedule (respecting quiet hours and holidays).`,
      });
      await loadData();
    } finally {
      setReleasingId(null);
    }
  }

  async function handleCancel(batch: BulkBatch) {
    setBanner(null);
    setCancellingId(batch.id);
    try {
      const res = await fetch(`/api/bulk-email/${batch.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason.trim() || "Cancelled by staff" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not cancel remaining emails." });
        return;
      }
      setCancelTargetId(null);
      setCancelReason("");
      setBanner({
        type: "ok",
        text: `Cancelled remaining unsent emails in "${batch.title}".`,
      });
      await loadData();
    } finally {
      setCancellingId(null);
    }
  }

  async function handleSaveBatchSize(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSavingBatchSize(true);
    try {
      const res = await fetch("/api/bulk-email", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batchSize: Number(batchSizeDraft) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not update batch size." });
        return;
      }
      setBanner({
        type: "ok",
        text: `Bulk sending batch size set to ${data.batchSize} emails per 15-minute run.`,
      });
      await loadData();
    } finally {
      setSavingBatchSize(false);
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col gap-4 max-w-[1140px]">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const chipClass = (active: boolean) =>
    `min-h-[36px] px-3 py-1.5 rounded-[8px] text-[13px] font-medium border cursor-pointer transition-colors ${
      active
        ? "bg-[#7720E9] text-white border-[#7720E9]"
        : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F3ECFD]"
    }`;

  return (
    <div className="flex flex-col gap-5 max-w-[1140px]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
            Bulk email
          </h1>
          <p className="text-[13px] text-[#777777] mt-1 mb-0">
            Head of Admissions and Super Admin only. Every email includes a one-click stop link,
            checks consent and opt-outs again right before sending, and goes out in small batches.
          </p>
        </div>

        <form onSubmit={handleSaveBatchSize} className="flex items-end gap-2">
          <div>
            <label htmlFor="bulk-batch-size" className="block text-[12px] text-[#777777] mb-1">
              Batch size (every 15 min)
            </label>
            <Input
              id="bulk-batch-size"
              type="number"
              min={1}
              max={200}
              className="w-[100px]"
              value={batchSizeDraft}
              onChange={(e) => setBatchSizeDraft(e.target.value)}
            />
          </div>
          <Button type="submit" variant="secondary" disabled={savingBatchSize}>
            {savingBatchSize ? "Saving..." : "Save"}
          </Button>
        </form>
      </div>

      {banner && (
        <div
          role="status"
          className={`px-4 py-3 rounded-[10px] text-[13px] border ${
            banner.type === "ok"
              ? "bg-[#E6F4EC] text-[#17613F] border-[#B7DEC7]"
              : "bg-[#FDECEA] text-[#C4251D] border-[#F3C4C0]"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Step 1: Audience & Template */}
      <Card>
        <h2 className="text-[17px] font-semibold m-0 mb-3">1. Choose audience and template</h2>
        <form onSubmit={handlePreview} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="bulk-template" className="block text-[13px] font-medium mb-1">
                Email template (English &amp; Kiswahili matched to each guardian)
              </label>
              <Select
                id="bulk-template"
                required
                value={templateKey}
                onChange={(e) => {
                  setTemplateKey(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choose a template...</option>
                {(meta?.templates ?? []).map((t) => {
                  const langs = t.languages
                    .map((l) => (l === "en" ? "English" : "Kiswahili"))
                    .join(", ");
                  const approval =
                    t.enApproved || t.swApproved ? "Approved" : "Draft (test outbox only)";
                  return (
                    <option key={t.key} value={t.key}>
                      {t.name} — {t.category === "marketing" ? "Marketing" : "Service"} ({langs}) ·{" "}
                      {approval}
                    </option>
                  );
                })}
              </Select>
            </div>
            <div>
              <label htmlFor="bulk-title" className="block text-[13px] font-medium mb-1">
                Campaign label (internal, optional)
              </label>
              <Input
                id="bulk-title"
                placeholder="e.g. Term 2 Open Day reminder"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
          </div>

          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#E8E8ED]">
            <div>
              <div className="text-[13px] font-medium mb-1.5">Intake</div>
              <div className="flex flex-wrap gap-1.5">
                {(meta?.intakes ?? []).map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    aria-pressed={intakeIds.includes(i.id)}
                    onClick={() => {
                      setIntakeIds((prev) => toggleInList(prev, i.id));
                      setPreview(null);
                    }}
                    className={chipClass(intakeIds.includes(i.id))}
                  >
                    {i.name}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={intakeIds.includes("none")}
                  onClick={() => {
                    setIntakeIds((prev) => toggleInList(prev, "none"));
                    setPreview(null);
                  }}
                  className={chipClass(intakeIds.includes("none"))}
                >
                  No intake chosen
                </button>
              </div>
            </div>

            <div>
              <div className="text-[13px] font-medium mb-1.5">Section</div>
              <div className="flex flex-wrap gap-1.5">
                {(meta?.sections ?? []).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={sectionIds.includes(s.id)}
                    onClick={() => {
                      setSectionIds((prev) => toggleInList(prev, s.id));
                      setPreview(null);
                    }}
                    className={chipClass(sectionIds.includes(s.id))}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-medium mb-1.5">Grade</div>
              <div className="flex flex-wrap gap-1.5">
                {(meta?.grades ?? []).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={gradeIds.includes(g.id)}
                    onClick={() => {
                      setGradeIds((prev) => toggleInList(prev, g.id));
                      setPreview(null);
                    }}
                    className={chipClass(gradeIds.includes(g.id))}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-medium mb-1.5">Stage</div>
              <div className="flex flex-wrap gap-1.5">
                {STAGE_OPTIONS.map((st) => (
                  <button
                    key={st.value}
                    type="button"
                    aria-pressed={stages.includes(st.value)}
                    onClick={() => {
                      setStages((prev) => toggleInList(prev, st.value));
                      setPreview(null);
                    }}
                    className={chipClass(stages.includes(st.value))}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-medium mb-1.5">First source</div>
              <div className="flex flex-wrap gap-1.5">
                {CHANNEL_OPTIONS.map((ch) => (
                  <button
                    key={ch.value}
                    type="button"
                    aria-pressed={firstChannels.includes(ch.value)}
                    onClick={() => {
                      setFirstChannels((prev) => toggleInList(prev, ch.value));
                      setPreview(null);
                    }}
                    className={chipClass(firstChannels.includes(ch.value))}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="text-[13px] font-medium mb-1.5">Family flags</div>
              <div className="flex flex-wrap gap-1.5">
                {FAMILY_FLAGS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    aria-pressed={familyFlags.includes(f.key)}
                    onClick={() => {
                      setFamilyFlags((prev) => toggleInList(prev, f.key));
                      setPreview(null);
                    }}
                    className={chipClass(familyFlags.includes(f.key))}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {(meta?.tags?.length ?? 0) > 0 && (
              <div className="md:col-span-2">
                <div className="text-[13px] font-medium mb-1.5">Tags</div>
                <div className="flex flex-wrap gap-1.5">
                  {(meta?.tags ?? []).map((t) => (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={selectedTags.includes(t)}
                      onClick={() => {
                        setSelectedTags((prev) => toggleInList(prev, t));
                        setPreview(null);
                      }}
                      className={chipClass(selectedTags.includes(t))}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button type="submit" disabled={previewing || !templateKey}>
              <Eye className="w-4 h-4" />
              {previewing ? "Checking audience..." : "Preview audience & message"}
            </Button>
          </div>
        </form>
      </Card>

      {/* Step 2: Preview */}
      {preview && (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[17px] font-semibold m-0">
                2. Preview: {preview.templateName}
              </h2>
              <p className="text-[13px] text-[#777777] mt-0.5 mb-0">
                Category:{" "}
                <strong>
                  {preview.category === "marketing"
                    ? "Marketing (only guardians with marketing consent)"
                    : "Service"}
                </strong>
                {" · "}
                Delivery:{" "}
                <strong>
                  {preview.deliveryMode.effectiveMode === "live"
                    ? `Live to ${preview.deliveryMode.allowlistCount} tester ${preview.deliveryMode.allowlistCount === 1 ? "address" : "addresses"} only`
                    : "Test outbox"}
                </strong>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <StatusPill
                tone={preview.recipientCount > 0 ? "done" : "due_soon"}
                label={`${preview.recipientCount} will get this`}
              />
              <StatusPill tone="on_track" label={`${preview.excludedTotal} left out`} />
            </div>
          </div>

          {!preview.allUsedTemplatesApproved && (
            <div className="mb-4 px-3.5 py-2.5 rounded-[8px] bg-[#EDF2FC] text-[#2457C5] text-[13px]">
              This template is still a draft (not yet approved by the school). It can be tested in
              the test outbox, but live sending will refuse it until approved.
            </div>
          )}

          {/* Exclusions breakdown */}
          {preview.excludedTotal > 0 && (
            <div className="mb-4 p-3.5 rounded-[10px] bg-[#F3ECFD] border border-[#E8E8ED]">
              <div className="text-[13px] font-semibold mb-1.5">Why families were left out</div>
              <ul className="m-0 pl-5 text-[13px] text-[#1D1D1F] flex flex-col gap-1">
                {Object.entries(preview.excludedByReason)
                  .filter(([, count]) => count > 0)
                  .map(([reason, count]) => (
                    <li key={reason}>
                      <strong>{count}</strong> — {EXCLUSION_LABELS[reason] ?? reason}
                    </li>
                  ))}
              </ul>
            </div>
          )}

          {/* Sample rendered previews */}
          {preview.samplePreviews.length > 0 && (
            <div className="flex flex-col gap-3 mb-4">
              <div className="text-[13px] font-semibold">
                Message preview with real merge fields
              </div>
              {preview.samplePreviews.map((sample) => (
                <div
                  key={sample.email}
                  className="p-3.5 rounded-[10px] border border-[#D2D2DA] bg-white text-[13px]"
                >
                  <div className="text-[12px] text-[#777777] mb-1">
                    <strong>{sample.language === "sw" ? "Kiswahili" : "English"}</strong> · To:{" "}
                    {sample.guardianName} ({sample.email}) · {sample.familyName}
                  </div>
                  <div className="font-semibold text-[#1D1D1F] mb-2">Subject: {sample.subject}</div>
                  <div className="whitespace-pre-wrap text-[#1D1D1F]">{sample.body}</div>
                  <div className="mt-2 pt-2 border-t border-[#E8E8ED] text-[12px] text-[#777777]">
                    Includes the one-click stop link and privacy notice footer on every email.
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={creating || preview.recipientCount === 0}
              onClick={handleCreateDraft}
            >
              <Mail className="w-4 h-4" />
              {creating
                ? "Creating draft..."
                : `Create draft for ${preview.recipientCount} ${preview.recipientCount === 1 ? "recipient" : "recipients"}`}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setPreview(null)}>
              Close preview
            </Button>
          </div>
        </Card>
      )}

      {/* Step 3: Drafts & Batches */}
      <Card>
        <h2 className="text-[17px] font-semibold m-0 mb-3">Bulk email batches</h2>
        {batches.length === 0 ? (
          <p className="text-[13px] text-[#777777] m-0">No bulk email batches created yet.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {batches.map((b) => {
              const canRelease = b.status === "draft";
              const canCancel =
                b.status === "draft" || b.status === "released" || b.status === "sending";
              return (
                <div
                  key={b.id}
                  className="p-4 rounded-[10px] border border-[#E8E8ED] bg-white flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="text-[15px] font-semibold text-[#1D1D1F]">{b.title}</div>
                      <div className="text-[12px] text-[#777777] mt-0.5">
                        {b.category === "marketing" ? "Marketing" : "Service"} · Created{" "}
                        {formatDateTimeNairobi(b.createdAt)}
                        {b.createdByName ? ` by ${b.createdByName}` : ""}
                        {b.releasedAt && (
                          <>
                            {" · "}Released {formatDateTimeNairobi(b.releasedAt)}
                            {b.releasedByName ? ` by ${b.releasedByName}` : ""}
                          </>
                        )}
                      </div>
                    </div>
                    <StatusPill
                      tone={
                        b.status === "completed"
                          ? "done"
                          : b.status === "cancelled"
                            ? "overdue"
                            : b.status === "draft"
                              ? "due_soon"
                              : "info"
                      }
                      label={
                        b.status === "draft"
                          ? "Draft (not released)"
                          : b.status === "released"
                            ? "Released (waiting for batch)"
                            : b.status === "sending"
                              ? "Sending in batches"
                              : b.status === "completed"
                                ? "Completed"
                                : "Cancelled"
                      }
                    />
                  </div>

                  {/* Live counts */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[13px]">
                    <div className="p-2.5 rounded-[8px] bg-[#E6F4EC] text-[#17613F]">
                      <div className="text-[11px]">Sent</div>
                      <div className="text-[18px] font-semibold">{b.counts.sent}</div>
                    </div>
                    <div className="p-2.5 rounded-[8px] bg-[#EDF2FC] text-[#1B469F]">
                      <div className="text-[11px]">Waiting</div>
                      <div className="text-[18px] font-semibold">{b.counts.waiting}</div>
                    </div>
                    <div className="p-2.5 rounded-[8px] bg-[#F3ECFD] text-[#777777]">
                      <div className="text-[11px]">Skipped</div>
                      <div className="text-[18px] font-semibold">{b.counts.skipped}</div>
                    </div>
                    <div className="p-2.5 rounded-[8px] bg-[#FDECEA] text-[#C4251D]">
                      <div className="text-[11px]">Failed</div>
                      <div className="text-[18px] font-semibold">{b.counts.failed}</div>
                    </div>
                  </div>

                  {b.cancelReason && (
                    <div className="text-[12px] text-[#C4251D]">
                      Cancelled: {b.cancelReason}
                    </div>
                  )}

                  {/* Separate release confirmation */}
                  {canRelease && releaseConfirmId === b.id ? (
                    <div className="p-3.5 rounded-[10px] bg-[#EDF2FC] border border-[#2457C5] flex flex-wrap items-center justify-between gap-3">
                      <div className="text-[13px] text-[#1D1D1F]">
                        <strong>
                          Confirm release to {b.recipientCount}{" "}
                          {b.recipientCount === 1 ? "recipient" : "recipients"}?
                        </strong>{" "}
                        Emails will send in batches of {meta?.batchSize ?? 40} every 15 minutes
                        (quiet hours and holidays apply).
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          disabled={releasingId === b.id}
                          onClick={() => handleRelease(b)}
                        >
                          <Send className="w-4 h-4" />
                          {releasingId === b.id
                            ? "Releasing..."
                            : `Release to ${b.recipientCount}`}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => setReleaseConfirmId(null)}
                        >
                          Back
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {/* Cancel confirmation */}
                  {canCancel && cancelTargetId === b.id ? (
                    <div className="p-3.5 rounded-[10px] bg-[#FDECEA] border border-[#F3C4C0] flex flex-col gap-2">
                      <div className="text-[13px] text-[#C4251D] font-medium">
                        Cancel the {b.counts.waiting} unsent{" "}
                        {b.counts.waiting === 1 ? "email" : "emails"}? Already sent emails stay in
                        family history.
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          placeholder="Reason for cancelling (optional)"
                          className="max-w-[320px]"
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                        />
                        <Button
                          type="button"
                          variant="danger"
                          disabled={cancellingId === b.id}
                          onClick={() => handleCancel(b)}
                        >
                          {cancellingId === b.id ? "Cancelling..." : "Confirm cancel"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            setCancelTargetId(null);
                            setCancelReason("");
                          }}
                        >
                          Keep waiting
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {/* Action buttons */}
                  <div className="flex flex-wrap items-center gap-2">
                    {canRelease && releaseConfirmId !== b.id && (
                      <Button type="button" onClick={() => setReleaseConfirmId(b.id)}>
                        <Send className="w-4 h-4" />
                        Release ({b.recipientCount})
                      </Button>
                    )}
                    {canCancel && b.counts.waiting > 0 && cancelTargetId !== b.id && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setCancelTargetId(b.id);
                          setCancelReason("");
                        }}
                      >
                        <XCircle className="w-4 h-4" />
                        Cancel remaining ({b.counts.waiting})
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
