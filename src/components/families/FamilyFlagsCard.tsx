"use client";

import React, { useState } from "react";
import { Pencil, X } from "lucide-react";
import { Button, Card, Input } from "@/components/ui/primitives";
import {
  FAMILY_FLAGS,
  FAMILY_TAG_MAX_LENGTH,
  FAMILY_TAGS_MAX,
  type FamilyFlagKey,
  type FamilyFlags,
  FLAG_DETAIL_MAX,
} from "@/lib/family-flags";

export interface FamilyFlagsView {
  flags: FamilyFlags;
  tags: string[];
  /** Tags that PREMIUM EDUCATIONAL INSTITUTION CRM sets itself. Shown, but not editable. */
  systemTags: string[];
  suggestions: Array<{ key: FamilyFlagKey; reason: string }>;
}

const pillClass =
  "inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] text-[12px] leading-[18px] font-medium";

export function FlagPills({ labels }: { labels: string[] }) {
  return labels.map((label) => (
    <span key={label} className={`${pillClass} bg-[#EDF2FC] text-[#2457C5]`}>
      {label}
    </span>
  ));
}

export function FamilyFlagsCard({
  familyId,
  view,
  canEdit,
  onSaved,
}: {
  familyId: string;
  view: FamilyFlagsView;
  canEdit: boolean;
  onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [flags, setFlags] = useState<FamilyFlags>({});
  const [tags, setTags] = useState<string[]>([]);
  const [newTag, setNewTag] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customTags = view.tags.filter((t) => !view.systemTags.includes(t));
  const active = FAMILY_FLAGS.filter((f) => view.flags[f.key]);

  function startEditing() {
    setFlags(view.flags);
    setTags(customTags);
    setNewTag("");
    setError(null);
    setEditing(true);
  }

  function withNewTag(): string[] {
    const tag = newTag.replace(/\s+/g, " ").trim();
    return tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase()) ? [...tags, tag] : tags;
  }

  function addTag() {
    setTags(withNewTag());
    setNewTag("");
  }

  async function save(next: { flags: FamilyFlags; tags: string[] }) {
    setError(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/families/${familyId}/flags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setError(json.error ?? "Could not save the flags.");
        return;
      }
      await onSaved();
      setEditing(false);
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const errorBox = error && (
    <div role="alert" className="mt-3 px-3 py-2 rounded-[8px] text-[13px] bg-[#FDECEA] text-[#C4251D]">
      {error}
    </div>
  );

  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
          Flags and tags
        </h2>
        {canEdit && !editing && (
          <button
            type="button"
            onClick={startEditing}
            aria-label="Edit flags and tags"
            className="inline-flex items-center gap-1 min-h-[36px] bg-transparent border-0 p-0 text-[13px] font-medium text-[#2457C5] cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
            Edit
          </button>
        )}
      </div>

      {editing ? (
        <form
          className="mt-3 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ flags, tags: withNewTag() });
          }}
        >
          <fieldset className="border-0 m-0 p-0 flex flex-col gap-2">
            <legend className="sr-only">Flags</legend>
            {FAMILY_FLAGS.map((f) => (
              <div key={f.key}>
                <label className="flex items-start gap-2.5 py-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(flags[f.key])}
                    onChange={(e) => setFlags({ ...flags, [f.key]: e.target.checked })}
                    className="w-[18px] h-[18px] mt-0.5 shrink-0 accent-[#2457C5]"
                  />
                  <span>
                    <span className="block text-[14px] font-medium">{f.label}</span>
                    <span className="block text-[12px] leading-[18px] text-[#777777]">{f.hint}</span>
                  </span>
                </label>
                {f.detail && flags[f.key] && (
                  <div className="pl-[28px] pb-1">
                    <label htmlFor={`flag-${f.detail.key}`} className="block text-[13px] mb-1">
                      {f.detail.label} <span className="text-[#777777]">optional</span>
                    </label>
                    <Input
                      id={`flag-${f.detail.key}`}
                      maxLength={FLAG_DETAIL_MAX}
                      placeholder={f.detail.placeholder}
                      value={flags[f.detail.key] ?? ""}
                      onChange={(e) => setFlags({ ...flags, [f.detail!.key]: e.target.value })}
                    />
                  </div>
                )}
              </div>
            ))}
          </fieldset>

          <div>
            <label htmlFor="new-family-tag" className="block text-[14px] font-medium mb-1.5">
              Tags
            </label>
            {tags.length > 0 && (
              <ul className="list-none m-0 mb-2 p-0 flex flex-wrap gap-1.5">
                {tags.map((t) => (
                  <li key={t} className={`${pillClass} bg-[#EFEFF4] text-[#1D1D1F] !py-0 !pr-1`}>
                    {t}
                    <button
                      type="button"
                      aria-label={`Remove tag ${t}`}
                      onClick={() => setTags(tags.filter((x) => x !== t))}
                      className="inline-flex items-center justify-center w-7 h-7 bg-transparent border-0 p-0 text-[#777777] hover:text-[#C4251D] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {tags.length < FAMILY_TAGS_MAX && (
              <div className="flex gap-2">
                <Input
                  id="new-family-tag"
                  maxLength={FAMILY_TAG_MAX_LENGTH}
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newTag.trim()) {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  placeholder="e.g. Open day helper"
                />
                <Button type="button" variant="secondary" disabled={!newTag.trim()} onClick={addTag}>
                  Add
                </Button>
              </div>
            )}
            <p className="mt-1.5 mb-0 text-[12px] leading-[18px] text-[#777777]">
              Do not record health or disciplinary information.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          {active.length === 0 && view.tags.length === 0 ? (
            <p className="mt-2 mb-0 text-[13px] text-[#777777]">None yet.</p>
          ) : (
            <div className="mt-3 flex flex-col gap-2 text-[13px]">
              {active.map((f) => (
                <div key={f.key} className="flex flex-wrap items-center gap-2">
                  <FlagPills labels={[f.label]} />
                  {f.detail && view.flags[f.detail.key] && (
                    <span className="break-words min-w-0">{view.flags[f.detail.key]}</span>
                  )}
                </div>
              ))}
              {view.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {view.tags.map((t) => (
                    <span key={t} className={`${pillClass} bg-[#EFEFF4] text-[#1D1D1F]`}>
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {view.suggestions.map((s) => {
            const label = FAMILY_FLAGS.find((f) => f.key === s.key)!.label;
            return (
              <div key={s.key} className="mt-3 px-3 py-2.5 rounded-[8px] bg-[#EDF2FC] text-[13px] leading-[20px]">
                <strong className="font-semibold">{label}?</strong> {s.reason}
                <div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void save({ flags: { ...view.flags, [s.key]: true }, tags: customTags })
                    }
                    className="min-h-[36px] bg-transparent border-0 p-0 text-[13px] font-medium text-[#2457C5] cursor-pointer"
                  >
                    Add this flag
                  </button>
                </div>
              </div>
            );
          })}
        </>
      )}
      {errorBox}
    </Card>
  );
}
