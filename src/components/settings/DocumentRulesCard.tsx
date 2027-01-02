"use client";

import { useEffect, useState } from "react";
import { Button, Card, Select } from "@/components/ui/primitives";

interface DocTypeRule {
  id: string;
  slug: string;
  name: string;
  requiredBeforeStage: string | null;
  exemptSectionSlugs: string[];
}

interface SectionOption {
  slug: string;
  name: string;
}

const STAGE_OPTIONS = [
  { value: "", label: "Optional (not required)" },
  { value: "application_complete", label: "Before Application complete (uploaded)" },
  { value: "interview_or_assessment", label: "Before Interview or assessment (uploaded)" },
  { value: "offer_issued", label: "Before Offer issued (verified)" },
];

export function DocumentRulesCard() {
  const [docTypes, setDocTypes] = useState<DocTypeRule[]>([]);
  const [sections, setSections] = useState<SectionOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/settings/document-rules")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setDocTypes(data.documentTypes ?? []);
          setSections(data.sections ?? []);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  function updateLocal(id: string, patch: Partial<DocTypeRule>) {
    setDocTypes((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }

  function toggleExempt(id: string, slug: string) {
    setDocTypes((prev) =>
      prev.map((d) => {
        if (d.id !== id) return d;
        const has = d.exemptSectionSlugs.includes(slug);
        return {
          ...d,
          exemptSectionSlugs: has
            ? d.exemptSectionSlugs.filter((s) => s !== slug)
            : [...d.exemptSectionSlugs, slug],
        };
      })
    );
  }

  async function saveRule(doc: DocTypeRule) {
    setSavingId(doc.id);
    setMsg(null);
    try {
      const res = await fetch("/api/settings/document-rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentTypeId: doc.id,
          requiredBeforeStage: doc.requiredBeforeStage || null,
          exemptSectionSlugs: doc.exemptSectionSlugs,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMsg({ type: "err", text: json.error ?? "Could not save document rule." });
        return;
      }
      setMsg({ type: "ok", text: `Saved stage rule for ${doc.name}.` });
    } finally {
      setSavingId(null);
    }
  }

  return (
    <Card className="mt-5">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">
        Document rules by stage and section
      </h2>
      <p className="text-[13px] text-[#777777] mt-0.5 mb-4">
        Uploaded is enough to enter Interview or assessment; Offer issued requires every required
        document to be verified. Tick any section where a document is not required (for example,
        Pre-school for report forms).
      </p>

      {msg && (
        <div
          className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
            msg.type === "ok"
              ? "bg-[#E6F4EC] text-[#17613F]"
              : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {loading ? (
        <p className="text-[13px] text-[#777777] m-0">Loading document rules...</p>
      ) : (
        <div className="flex flex-col divide-y divide-[#E8E8ED]">
          {docTypes.map((doc) => (
            <div key={doc.id} className="py-3.5 first:pt-0 last:pb-0 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-[14px] font-semibold text-[#1D1D1F]">{doc.name}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={`Required before stage for ${doc.name}`}
                    className="!w-auto !min-w-[260px] !min-h-[40px]"
                    value={doc.requiredBeforeStage ?? ""}
                    onChange={(e) =>
                      updateLocal(doc.id, {
                        requiredBeforeStage: e.target.value || null,
                      })
                    }
                  >
                    {STAGE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    variant="secondary"
                    className="!min-h-[40px]"
                    disabled={savingId === doc.id}
                    onClick={() => saveRule(doc)}
                  >
                    {savingId === doc.id ? "Saving..." : "Save"}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-[#777777]">
                <span className="font-medium text-[#1D1D1F]">Not required for:</span>
                {sections.map((sec) => {
                  const checked = doc.exemptSectionSlugs.includes(sec.slug);
                  return (
                    <label
                      key={sec.slug}
                      className="inline-flex items-center gap-1.5 cursor-pointer text-[#1D1D1F]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleExempt(doc.id, sec.slug)}
                        className="w-4 h-4 accent-[#2457C5]"
                      />
                      <span>{sec.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
