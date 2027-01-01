"use client";

import React, { useEffect, useState } from "react";
import { Button, Card, Select } from "@/components/ui/primitives";
import {
  configurableFields,
  SECTION_SLUGS,
  type FieldRule,
  type FieldRuleOverrides,
  type SectionSlug,
} from "@/lib/application-form";

const SECTION_NAMES: Record<SectionSlug, string> = {
  "pre-school": "Pre-school",
  primary: "Primary",
  junior: "Junior",
  senior: "Senior",
  cambridge: "Cambridge Education",
};

const FIELDS = configurableFields();

/** Which questions the application form asks, section by section (APP-05). */
export function ApplicationFormRulesCard() {
  const [rules, setRules] = useState<FieldRuleOverrides | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    fetch("/api/settings/application-form")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => setRules(data.rules ?? {}))
      .catch(() => setMsg({ ok: false, text: "Could not load the application form questions." }));
  }, []);

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/settings/application-form", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ ok: false, text: data.error ?? "Could not save the questions." });
        return;
      }
      setRules(data.rules);
      setMsg({ ok: true, text: "Saved. Forms opened from now on use these questions." });
    } catch {
      setMsg({ ok: false, text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mt-5">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">Application form questions</h2>
      <p className="text-[13px] text-[#777777] mt-0.5 mb-4">
        Choose what each section asks. The child&apos;s name and date of birth, and the
        parent&apos;s name, relationship and phone, are always asked. Documents are set in the card
        below.
      </p>

      {msg && (
        <div
          role="status"
          className={`mb-4 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
            msg.ok ? "bg-[#E6F4EC] text-[#17613F]" : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {rules && (
        <>
          <div className="flex flex-col divide-y divide-[#E8E8ED]">
            {FIELDS.map((field) => (
              <fieldset key={field.key} className="border-0 m-0 p-0 py-3">
                <legend className="float-left w-full text-[14px] font-semibold text-[#1D1D1F] mb-2 p-0">
                  {field.label}
                </legend>
                <div className="clear-both grid grid-cols-2 lg:grid-cols-5 gap-2.5">
                  {SECTION_SLUGS.map((section) => (
                    <label key={section} className="text-[12px] text-[#777777]">
                      {SECTION_NAMES[section]}
                      <Select
                        className="!min-h-[40px]"
                        value={rules[field.key]?.[section] ?? field.defaults[section]}
                        onChange={(e) =>
                          setRules({
                            ...rules,
                            [field.key]: {
                              ...rules[field.key],
                              [section]: e.target.value as FieldRule,
                            },
                          })
                        }
                      >
                        <option value="required">Required</option>
                        <option value="optional">Optional</option>
                        <option value="hidden">Not asked</option>
                      </Select>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <Button type="button" className="mt-3" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : "Save questions"}
          </Button>
        </>
      )}
    </Card>
  );
}
