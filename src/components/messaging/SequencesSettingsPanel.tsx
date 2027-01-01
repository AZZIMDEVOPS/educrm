"use client";

import { useCallback, useEffect, useState } from "react";
import { SEQUENCE_STAGE_OPTIONS } from "@/lib/sequence-shared";

interface SequenceStep {
  stepOrder: number;
  templateSlug: string;
  delayWorkingDays: number;
}

interface SequenceRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: "service" | "marketing";
  validStages: string[];
  stepsJson: SequenceStep[];
  version: number;
  isActive: boolean;
  approvalStatus: "awaiting_approval" | "approved";
  runningCount: number;
}

const STAGE_OPTIONS = SEQUENCE_STAGE_OPTIONS;

const STAGE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  STAGE_OPTIONS.map((s) => [s.value, s.label])
);

interface TemplateOption {
  slug: string;
  name: string;
  category: "service" | "marketing";
  languages: string[];
  allApproved: boolean;
}

function formatLanguageList(langs: string[]): string {
  const ordered = [...langs].sort((a, b) =>
    a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b)
  );
  return ordered
    .map((l) => (l === "en" ? "English" : l === "sw" ? "Kiswahili" : l))
    .join(", ");
}

function formatTemplateOptionLabel(opt: TemplateOption): string {
  const langs = formatLanguageList(opt.languages);
  return langs ? `${opt.name} (${langs})` : opt.name;
}

export function SequencesSettingsPanel() {
  const [sequences, setSequences] = useState<SequenceRow[]>([]);
  const [templateOptions, setTemplateOptions] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmStopAllId, setConfirmStopAllId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<"service" | "marketing">("service");
  const [validStages, setValidStages] = useState<string[]>(["new", "contacted"]);
  const [approvalStatus, setApprovalStatus] = useState<"awaiting_approval" | "approved">(
    "awaiting_approval"
  );
  const [isActive, setIsActive] = useState(false);
  const [steps, setSteps] = useState<SequenceStep[]>([
    { stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 },
  ]);
  const [saving, setSaving] = useState(false);

  const loadSequences = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sequences");
      const json = await res.json();
      if (res.ok && Array.isArray(json.sequences)) {
        setSequences(json.sequences);
      }
      if (res.ok && Array.isArray(json.templateOptions)) {
        setTemplateOptions(json.templateOptions);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSequences();
  }, [loadSequences]);

  const categoryTemplateOptions = templateOptions.filter((t) => t.category === category);

  function openNewForm() {
    setEditingId(null);
    setName("");
    setDescription("");
    setCategory("service");
    setValidStages(["new", "contacted"]);
    setApprovalStatus("awaiting_approval");
    setIsActive(false);
    const serviceOpts = templateOptions.filter((t) => t.category === "service");
    setSteps([
      {
        stepOrder: 1,
        templateSlug: serviceOpts[0]?.slug ?? "seq_new_enquiry_1",
        delayWorkingDays: 2,
      },
    ]);
    setShowForm(true);
    setFeedback(null);
  }

  function openEditForm(seq: SequenceRow) {
    setEditingId(seq.id);
    setName(seq.name);
    setDescription(seq.description ?? "");
    setCategory(seq.category);
    setValidStages(seq.validStages.length > 0 ? seq.validStages : ["new", "contacted"]);
    setApprovalStatus(seq.approvalStatus);
    setIsActive(seq.isActive);
    setSteps(
      (seq.stepsJson ?? []).length > 0
        ? seq.stepsJson.map((s, idx) => ({
            stepOrder: idx + 1,
            templateSlug: s.templateSlug,
            delayWorkingDays: s.delayWorkingDays,
          }))
        : [{ stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 }]
    );
    setShowForm(true);
    setFeedback(null);
  }

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        name,
        description: description.trim() || null,
        category,
        validStages,
        approvalStatus,
        isActive,
        steps: steps.map((s, idx) => ({
          stepOrder: idx + 1,
          templateSlug: s.templateSlug.trim(),
          delayWorkingDays: Math.max(1, Number(s.delayWorkingDays) || 1),
        })),
      };
      const url = editingId ? `/api/sequences/${editingId}` : "/api/sequences";
      const method = editingId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not save sequence." });
        return;
      }
      setShowForm(false);
      setEditingId(null);
      setFeedback({
        tone: "ok",
        text: editingId
          ? "Sequence updated. Running sequences keep the version they started with."
          : "Follow-up sequence created.",
      });
      await loadSequences();
    } catch {
      setFeedback({ tone: "err", text: "Network error saving sequence." });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(seq: SequenceRow) {
    setBusyId(seq.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/sequences/${seq.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !seq.isActive }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not update sequence." });
        return;
      }
      setFeedback({
        tone: "ok",
        text: !seq.isActive
          ? `"${seq.name}" is now switched on for new starts.`
          : `"${seq.name}" is switched off for new starts. Any already running continue unless you stop them.`,
      });
      await loadSequences();
    } finally {
      setBusyId(null);
    }
  }

  async function handleStopAllRunning(seq: SequenceRow) {
    setBusyId(seq.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/sequences/${seq.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop_all" }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "err", text: json.error ?? "Could not stop running sequences." });
        return;
      }
      setConfirmStopAllId(null);
      setFeedback({
        tone: "ok",
        text: `Stopped ${json.stoppedCount ?? 0} running ${
          json.stoppedCount === 1 ? "sequence" : "sequences"
        } and cancelled ${json.cancelledDrafts ?? 0} waiting ${
          json.cancelledDrafts === 1 ? "draft" : "drafts"
        }.`,
      });
      await loadSequences();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      id="follow-up-sequences"
      className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-4 sm:p-5 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="m-0 text-[16px] leading-[22px] font-semibold text-[#1D1D1F]">
            Follow-up sequences
          </h3>
          <p className="m-0 mt-1 text-[13px] text-[#777777]">
            Short follow-up series (up to 5 steps). Every step only creates a draft in
            Messages to release — a person releases each email.
          </p>
        </div>
        {!showForm && (
          <button
            type="button"
            onClick={openNewForm}
            className="min-h-[40px] rounded-[8px] bg-[#7720E9] px-3.5 text-[13px] font-medium text-white hover:bg-[#4A1296] cursor-pointer shrink-0"
          >
            New sequence
          </button>
        )}
      </div>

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

      {showForm && (
        <form
          onSubmit={handleSaveForm}
          className="rounded-[10px] border border-[#D2D2DA] bg-[#FAFAFC] p-4 flex flex-col gap-3"
        >
          <div className="text-[14px] font-semibold text-[#1D1D1F]">
            {editingId ? "Edit follow-up sequence" : "Create follow-up sequence"}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Sequence name
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. New enquiry follow-up"
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
              />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              Category
              <select
                value={category}
                onChange={(e) => {
                  const nextCat: "service" | "marketing" =
                    e.target.value === "marketing" ? "marketing" : "service";
                  setCategory(nextCat);
                  const nextOpts = templateOptions.filter((t) => t.category === nextCat);
                  const allowed = new Set(nextOpts.map((t) => t.slug));
                  const fallbackSlug = nextOpts[0]?.slug ?? "";
                  setSteps((prev) =>
                    prev.map((s) =>
                      allowed.has(s.templateSlug)
                        ? s
                        : { ...s, templateSlug: fallbackSlug }
                    )
                  );
                }}
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
              >
                <option value="service">Service (admissions replies)</option>
                <option value="marketing">Marketing (requires school-news consent)</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
            Description (optional)
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="When staff should use this sequence"
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-[#1D1D1F]">
              Valid stages (sequence stops if the child moves outside these)
            </span>
            <div className="flex flex-wrap gap-2">
              {STAGE_OPTIONS.map((opt) => {
                const checked = validStages.includes(opt.value);
                return (
                  <label
                    key={opt.value}
                    className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#D2D2DA] bg-white px-2.5 py-1.5 text-[12px] text-[#1D1D1F] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setValidStages((prev) => [...prev, opt.value]);
                        } else {
                          setValidStages((prev) => prev.filter((v) => v !== opt.value));
                        }
                      }}
                    />
                    {opt.label}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              School approval
              <select
                value={approvalStatus}
                onChange={(e) =>
                  setApprovalStatus(
                    e.target.value === "approved" ? "approved" : "awaiting_approval"
                  )
                }
                className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] text-[#1D1D1F]"
              >
                <option value="awaiting_approval">Awaiting school approval</option>
                <option value="approved">Approved by school</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-[13px] font-medium text-[#1D1D1F] pt-5 cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              Switched on for new starts
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[#1D1D1F]">
                Steps ({steps.length} of 5 max)
              </span>
              {steps.length < 5 && categoryTemplateOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      {
                        stepOrder: prev.length + 1,
                        templateSlug: categoryTemplateOptions[0]?.slug ?? "",
                        delayWorkingDays: 3,
                      },
                    ])
                  }
                  className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#7720E9] cursor-pointer"
                >
                  Add step
                </button>
              )}
            </div>

            {categoryTemplateOptions.length === 0 ? (
              <div
                role="alert"
                className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2.5 text-[13px] text-[#2457C5]"
              >
                No {category} templates are available for follow-up sequences yet. Create a{" "}
                {category} template in Message templates above first.
              </div>
            ) : (
              steps.map((step, idx) => (
                <div
                  key={idx}
                  className="rounded-[8px] border border-[#E8E8ED] bg-white p-3 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#7720E9]">
                      Step {idx + 1}
                    </span>
                    {steps.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setSteps((prev) =>
                            prev
                              .filter((_, i) => i !== idx)
                              .map((s, i) => ({ ...s, stepOrder: i + 1 }))
                          )
                        }
                        className="text-[12px] text-[#C4251D] bg-transparent border-0 cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-[12px] text-[#777777]">
                      Template
                      <select
                        value={step.templateSlug}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, templateSlug: e.target.value } : s
                            )
                          )
                        }
                        className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-2.5 text-[13px] text-[#1D1D1F]"
                      >
                        {categoryTemplateOptions.map((t) => (
                          <option key={t.slug} value={t.slug}>
                            {formatTemplateOptionLabel(t)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-[12px] text-[#777777]">
                      {idx === 0 ? "Working days after start" : "Working days after previous sent"}
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={step.delayWorkingDays}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx
                                ? { ...s, delayWorkingDays: Math.max(1, Number(e.target.value) || 1) }
                                : s
                            )
                          )
                        }
                        className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-2.5 text-[13px] text-[#1D1D1F]"
                      />
                    </label>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="submit"
              disabled={saving || categoryTemplateOptions.length === 0}
              className="min-h-[44px] rounded-[8px] bg-[#7720E9] px-4 text-[14px] font-medium text-white disabled:opacity-60 cursor-pointer"
            >
              {saving ? "Saving..." : editingId ? "Save sequence" : "Create sequence"}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
              }}
              className="min-h-[44px] rounded-[10px] border border-[#D2D2DA] bg-white px-4 text-[14px] font-medium text-[#1D1D1F] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="m-0 text-[13px] text-[#777777]">Loading sequences...</p>
      ) : sequences.length === 0 ? (
        <p className="m-0 text-[13px] text-[#777777]">No follow-up sequences configured yet.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {sequences.map((seq) => {
            let cumulativeDays = 0;
            return (
              <div
                key={seq.id}
                className="rounded-[10px] border border-[#E8E8ED] bg-[#FAFAFC] p-3.5 flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-[#1D1D1F] break-words">
                      {seq.name}
                    </div>
                    {seq.description && (
                      <div className="text-[12px] text-[#777777] mt-0.5">{seq.description}</div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-[6px] px-2 py-0.5 text-[11px] font-medium ${
                        seq.isActive
                          ? "bg-[#E6F4EC] text-[#17613F]"
                          : "bg-[#EFEFF4] text-[#777777]"
                      }`}
                    >
                      {seq.isActive ? "Active" : "Off"}
                    </span>
                    <span
                      className={`rounded-[6px] px-2 py-0.5 text-[11px] font-medium ${
                        seq.approvalStatus === "approved"
                          ? "bg-[#EDF2FC] text-[#2457C5]"
                          : "bg-[#EDF2FC] text-[#2457C5]"
                      }`}
                    >
                      {seq.approvalStatus === "approved"
                        ? "Approved"
                        : "Awaiting school approval"}
                    </span>
                    <span className="rounded-[6px] bg-white border border-[#E8E8ED] px-2 py-0.5 text-[11px] text-[#777777] capitalize">
                      {seq.category}
                    </span>
                  </div>
                </div>

                <div className="text-[12px] text-[#777777] flex flex-wrap gap-x-3 gap-y-1">
                  <span>Version {seq.version}</span>
                  <span>
                    Stages:{" "}
                    {seq.validStages.map((s) => STAGE_LABEL_MAP[s] ?? s).join(", ")}
                  </span>
                  <span>
                    Running now: <strong className="text-[#1D1D1F]">{seq.runningCount}</strong>
                  </span>
                </div>

                <div className="flex flex-col gap-1 text-[12px] text-[#1D1D1F]">
                  {(seq.stepsJson ?? []).map((s) => {
                    cumulativeDays += s.delayWorkingDays;
                    const opt = templateOptions.find((t) => t.slug === s.templateSlug);
                    const tplLabel = opt ? formatTemplateOptionLabel(opt) : s.templateSlug;
                    return (
                      <div key={s.stepOrder} className="flex flex-wrap items-center gap-x-2">
                        <span className="font-medium text-[#7720E9]">Step {s.stepOrder}:</span>
                        <span>{tplLabel}</span>
                        <span className="text-[#777777]">
                          (day {cumulativeDays} · +{s.delayWorkingDays} working{" "}
                          {s.delayWorkingDays === 1 ? "day" : "days"})
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyId === seq.id}
                    onClick={() => void handleToggleActive(seq)}
                    className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-60 cursor-pointer"
                  >
                    {seq.isActive ? "Switch off" : "Switch on"}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === seq.id}
                    onClick={() => openEditForm(seq)}
                    className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#7720E9] hover:bg-[#F3ECFD] disabled:opacity-60 cursor-pointer"
                  >
                    Edit
                  </button>
                  {seq.runningCount > 0 &&
                    (confirmStopAllId === seq.id ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-1.5 text-[12px] text-[#C4251D]">
                        <span>
                          Stop all {seq.runningCount} running{" "}
                          {seq.runningCount === 1 ? "sequence" : "sequences"}?
                        </span>
                        <button
                          type="button"
                          disabled={busyId === seq.id}
                          onClick={() => void handleStopAllRunning(seq)}
                          className="min-h-[32px] rounded-[6px] bg-[#C4251D] px-2.5 text-[12px] font-medium text-white cursor-pointer"
                        >
                          {busyId === seq.id ? "Stopping..." : "Confirm stop all"}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === seq.id}
                          onClick={() => setConfirmStopAllId(null)}
                          className="min-h-[32px] rounded-[6px] border border-[#D2D2DA] bg-white px-2.5 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === seq.id}
                        onClick={() => setConfirmStopAllId(seq.id)}
                        className="min-h-[38px] rounded-[8px] border border-[#F3C4C0] bg-white px-3 text-[12px] font-medium text-[#C4251D] hover:bg-[#FDECEA] disabled:opacity-60 cursor-pointer"
                      >
                        Stop all running ({seq.runningCount})
                      </button>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
