"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, Plus, RefreshCw } from "lucide-react";
import { Button, Card, Input, Select, StatusPill } from "@/components/ui/primitives";
import { formatDateTimeNairobi, formatPhoneDisplay } from "@/lib/format";
import { formatStageLabel, type ApplicationStage } from "@/lib/pipeline-stages";
import {
  SCHOOL_PAGES,
  SOCIAL_KIND_LABELS,
  SOCIAL_PLATFORM_LABELS,
  SOCIAL_PLATFORMS,
  type SocialPlatform,
} from "@/lib/social";
import type { PossibleFamilyMatch } from "@/server/services/dedup-service";
import type { SocialFeedData, SocialFeedItem, SocialFeedTab } from "@/server/services/social-feed-service";

type Notice = { tone: "ok" | "err"; text: string; familyId?: string | null };

const PAGE_SIZE = 30;

async function post(url: string, body: unknown) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, data: { error: "Could not reach the server. Try again." } };
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function SocialFeedPanel({
  gradeOptions,
  canConnectPages,
  onReviewCount,
}: {
  gradeOptions: Array<{ id: string; name: string }>;
  canConnectPages: boolean;
  onReviewCount: (n: number) => void;
}) {
  const [tab, setTab] = useState<SocialFeedTab>("needs_review");
  const [platform, setPlatform] = useState<SocialPlatform | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [feed, setFeed] = useState<SocialFeedData | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [openFormId, setOpenFormId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const sp = new URLSearchParams({ tab, limit: String(limit) });
    if (platform) sp.set("platform", platform);
    try {
      const res = await fetch(`/api/social?${sp}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setNotice({ tone: "err", text: data.error ?? "Could not load the social feed." });
        return;
      }
      setFeed(data);
      if (!platform) onReviewCount(data.counts.needs_review);
    } catch {
      setNotice({ tone: "err", text: "Could not reach the server. Try again." });
    }
  }, [tab, platform, limit, onReviewCount]);

  useEffect(() => {
    void load();
  }, [load]);

  async function checkNow() {
    setBusy("check");
    setNotice(null);
    const { ok, data } = await post("/api/social", { action: "check_now" });
    setBusy(null);
    if (!ok) {
      setNotice({ tone: "err", text: data.error ?? "Could not check the pages." });
      return;
    }
    const r = data.result;
    if (r.skipped) {
      setNotice({ tone: "ok", text: "The pages are already being checked. Look again in a minute." });
    } else {
      const summary =
        r.newItems === 0
          ? "Nothing new."
          : `${plural(r.newItems, "new item")}: ${r.addedToPipeline} added to the pipeline, ${r.needsReview} to review, ${plural(r.notLeads, "not a lead", "not leads")}.`;
      setNotice({
        tone: r.problems.length > 0 ? "err" : "ok",
        text: [summary, ...r.problems].join(" "),
      });
    }
    await load();
  }

  async function act(item: SocialFeedItem, body: Record<string, unknown>, okText: string) {
    setBusy(item.id);
    setNotice(null);
    const { ok, data } = await post(`/api/social/${item.id}`, body);
    setBusy(null);
    setNotice(
      ok
        ? { tone: "ok", text: okText, familyId: data.familyId }
        : { tone: "err", text: data.error ?? "Could not do that." }
    );
    if (ok) await load();
  }

  const connected = feed?.connections.filter((c) => c.enabled) ?? [];
  const failing = connected.filter((c) => c.lastError);
  const lastChecked = connected
    .map((c) => c.lastSuccessAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop();

  const tabs: Array<{ key: SocialFeedTab; label: string }> = [
    { key: "needs_review", label: `To review (${feed?.counts.needs_review ?? 0})` },
    { key: "in_pipeline", label: `In the pipeline (${feed?.counts.in_pipeline ?? 0})` },
    { key: "not_lead", label: `Not leads (${feed?.counts.not_lead ?? 0})` },
    { key: "all", label: "All" },
  ];

  const chip = (active: boolean) =>
    `min-h-[40px] rounded-[8px] px-3.5 text-[13px] font-medium cursor-pointer border ${
      active
        ? "border-[#2457C5] bg-[#EDF2FC] text-[#2457C5]"
        : "border-[#D2D2DA] bg-white text-[#1D1D1F] hover:bg-[#F5F5F7]"
    }`;

  return (
    <div className="flex flex-col gap-4 max-w-[1040px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Page" className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={platform === null}
            onClick={() => setPlatform(null)}
            className={chip(platform === null)}
          >
            All pages
          </button>
          {SOCIAL_PLATFORMS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={platform === p}
              onClick={() => {
                setPlatform(p);
                setLimit(PAGE_SIZE);
              }}
              className={chip(platform === p)}
            >
              {SOCIAL_PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setShowAdd((v) => !v)} aria-expanded={showAdd}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add by hand
          </Button>
          {connected.length > 0 && (
            <Button variant="secondary" onClick={checkNow} disabled={busy === "check"}>
              <RefreshCw
                className={`w-4 h-4 ${busy === "check" ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {busy === "check" ? "Checking..." : "Check now"}
            </Button>
          )}
        </div>
      </div>

      {feed && (
        <p className="m-0 text-[13px] leading-[20px] text-[#777777]">
          {connected.length > 0 ? (
            <>
              Reading {connected.map((c) => SOCIAL_PLATFORM_LABELS[c.platform]).join(", ")}.{" "}
              {lastChecked ? `Last checked ${formatDateTimeNairobi(lastChecked)}.` : "Not checked yet."}{" "}
            </>
          ) : (
            <>No page is connected yet, so add comments and messages by hand for now. </>
          )}
          {connected.length < 4 &&
            (canConnectPages ? (
              <Link href="/settings?tab=social">Connect pages in Settings</Link>
            ) : (
              "The Super Admin can connect pages in Settings."
            ))}
        </p>
      )}

      {failing.map((c) => (
        <div
          key={c.platform}
          role="alert"
          className="rounded-[10px] border border-[#F3C4C0] bg-[#FDECEA] px-4 py-3 text-[13px] text-[#C4251D]"
        >
          {SOCIAL_PLATFORM_LABELS[c.platform]} is not fully read. {c.lastError}
        </div>
      ))}

      {showAdd && (
        <AddByHandForm
          initialPlatform={platform}
          onClose={() => setShowAdd(false)}
          onAdded={async (n) => {
            setShowAdd(false);
            setNotice(n);
            await load();
          }}
        />
      )}

      <div className="flex flex-wrap gap-2 border-b border-[#E8E8ED] pb-3" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => {
              setTab(t.key);
              setLimit(PAGE_SIZE);
            }}
            className={`min-h-[42px] rounded-[8px] px-4 text-[14px] font-medium cursor-pointer ${
              tab === t.key
                ? "bg-[#2457C5] text-white"
                : "border border-[#D2D2DA] bg-white text-[#1D1D1F] hover:bg-[#F5F5F7]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {notice && (
        <div
          role={notice.tone === "err" ? "alert" : "status"}
          className={`rounded-[10px] border px-4 py-3 text-[13px] ${
            notice.tone === "err"
              ? "border-[#F3C4C0] bg-[#FDECEA] text-[#C4251D]"
              : "border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F]"
          }`}
        >
          {notice.text}{" "}
          {notice.familyId && (
            <Link href={`/families/${notice.familyId}`} className="font-semibold underline">
              Open family record
            </Link>
          )}
        </div>
      )}

      {!feed ? (
        <p className="text-[14px] text-[#777777]">Loading the social feed...</p>
      ) : feed.items.length === 0 ? (
        <Card className="text-[14px] text-[#777777]">
          {tab === "needs_review" ? "Nothing is waiting for you." : "Nothing here yet."}
        </Card>
      ) : (
        feed.items.map((item) => (
          <article
            key={item.id}
            className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="m-0 text-[15px] leading-[22px] font-semibold text-[#1D1D1F] break-words">
                  {item.authorName ?? (item.textDeleted ? "Name deleted" : "Name not shared")}
                </h2>
                <div className="text-[13px] text-[#777777]">
                  {SOCIAL_PLATFORM_LABELS[item.platform]} {SOCIAL_KIND_LABELS[item.kind]} ·{" "}
                  {formatDateTimeNairobi(item.occurredAt)}
                  {item.enteredByHand ? " · Added by hand" : ""}
                </div>
              </div>
              <span className="rounded-[6px] bg-[#EDF2FC] px-2.5 py-1 text-[12px] font-medium text-[#2457C5]">
                Lead score {item.score}
              </span>
            </div>

            {item.postText && (
              <div className="text-[13px] text-[#777777] line-clamp-2">
                {item.kind === "lead_form" ? "Form" : "On your post"}: {item.postText}
              </div>
            )}
            {item.textDeleted ? (
              <p className="m-0 text-[13px] text-[#777777]">
                The text was deleted after 30 days, because this did not become a lead.
              </p>
            ) : (
              <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 text-[14px] leading-[21px] text-[#1D1D1F] whitespace-pre-wrap break-words max-h-[220px] overflow-y-auto">
                {item.text}
              </div>
            )}

            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Why it got this score">
              {item.reasons.map((r) => (
                <li
                  key={r.label}
                  className={`rounded-[6px] px-2.5 py-0.5 text-[12px] leading-[18px] ${
                    r.points < 0 ? "bg-[#FDECEA] text-[#C4251D]" : "bg-[#EFEFF4] text-[#777777]"
                  }`}
                >
                  {r.label}
                  {r.points !== 0 && ` ${r.points > 0 ? "+" : "−"}${Math.abs(r.points)}`}
                </li>
              ))}
            </ul>

            {item.reviewNote && item.status === "needs_review" && (
              <p className="m-0 text-[13px] text-[#1D1D1F]">{item.reviewNote}</p>
            )}

            {item.lead && (
              <p className="m-0 text-[13px] text-[#1D1D1F]">
                {item.addedAutomatically ? "Added automatically: " : "Added: "}
                <Link href={`/families/${item.lead.familyId}`} className="font-semibold">
                  {item.lead.familyName}
                </Link>
                {item.lead.reference && ` · ${item.lead.reference}`}
                {item.lead.stage && ` · ${formatStageLabel(item.lead.stage as ApplicationStage)}`}
                {` · ${item.lead.ownerName ?? "Unassigned"}`}
              </p>
            )}

            {openFormId === item.id ? (
              <LeadForm
                item={item}
                gradeOptions={gradeOptions}
                onCancel={() => setOpenFormId(null)}
                onAdded={async (familyId) => {
                  setOpenFormId(null);
                  setNotice({ tone: "ok", text: "Added to the pipeline.", familyId });
                  await load();
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {item.status !== "in_pipeline" && !item.textDeleted && (
                  <>
                    {item.candidates.map((c) => (
                      <Button
                        key={c.id}
                        disabled={busy === item.id}
                        onClick={() =>
                          act(
                            item,
                            { action: "add_to_family", familyId: c.id },
                            `Added to the ${c.displayName}.`
                          )
                        }
                      >
                        Add to {c.displayName}
                      </Button>
                    ))}
                    <Button
                      variant={
                        item.candidates.length > 0 || item.status !== "needs_review"
                          ? "secondary"
                          : "primary"
                      }
                      disabled={busy === item.id}
                      onClick={() => setOpenFormId(item.id)}
                    >
                      {item.candidates.length > 0 ? "Add as a new lead" : "Add to pipeline"}
                    </Button>
                    {item.status === "needs_review" && (
                      <Button
                        variant="secondary"
                        disabled={busy === item.id}
                        onClick={() => act(item, { action: "dismiss" }, "Moved to Not leads.")}
                      >
                        Not a lead
                      </Button>
                    )}
                  </>
                )}
                {item.lead &&
                  (item.repliedAt ? (
                    <StatusPill tone="done" label={`Replied ${formatDateTimeNairobi(item.repliedAt)}`} />
                  ) : (
                    <Button
                      variant="secondary"
                      disabled={busy === item.id}
                      onClick={() => act(item, { action: "replied" }, "Reply recorded.")}
                    >
                      I have replied
                    </Button>
                  ))}
                {item.permalink && (
                  <a
                    href={item.permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 px-2 text-[14px] font-medium"
                  >
                    Open on {SOCIAL_PLATFORM_LABELS[item.platform]}
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}
          </article>
        ))
      )}

      {feed?.hasMore && (
        <Button variant="secondary" className="self-start" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
          Show more
        </Button>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
      {label}
      {children}
    </label>
  );
}

function FormError({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="m-0 text-[13px] text-[#C4251D]">
      {text}
    </p>
  ) : null;
}

function AddByHandForm({
  initialPlatform,
  onClose,
  onAdded,
}: {
  initialPlatform: SocialPlatform | null;
  onClose: () => void;
  onAdded: (notice: Notice) => Promise<void>;
}) {
  const [platform, setPlatform] = useState<SocialPlatform>(initialPlatform ?? "facebook");
  const [kind, setKind] = useState<"comment" | "message">("comment");
  const [authorName, setAuthorName] = useState("");
  const [text, setText] = useState("");
  const [link, setLink] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const { ok, data } = await post("/api/social", {
      action: "add",
      platform,
      kind,
      authorName,
      text,
      link: link || null,
    });
    setSaving(false);
    if (!ok) {
      setError(data.error ?? "Could not add this.");
      return;
    }
    await onAdded({
      tone: "ok",
      text:
        data.outcome === "in_pipeline"
          ? `Lead score ${data.score}. Added to the pipeline.`
          : data.outcome === "needs_review"
            ? `Lead score ${data.score}. ${data.reviewNote ?? ""} It is under To review.`
            : `Lead score ${data.score}. This does not look like a lead. It is under Not leads.`,
      familyId: data.familyId,
    });
  }

  return (
    <Card>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <h2 className="m-0 text-[16px] font-semibold text-[#1D1D1F]">Add a comment or message</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Page">
            <Select value={platform} onChange={(e) => setPlatform(e.target.value as SocialPlatform)}>
              {SOCIAL_PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {SOCIAL_PLATFORM_LABELS[p]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value as "comment" | "message")}>
              <option value="comment">Comment</option>
              <option value="message">Private message</option>
            </Select>
          </Field>
          <Field label="Name shown">
            <Input required maxLength={120} value={authorName} onChange={(e) => setAuthorName(e.target.value)} />
          </Field>
        </div>
        <Field label="What they wrote">
          <textarea
            required
            rows={3}
            maxLength={5000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 py-2.5 text-[15px] font-normal text-[#1D1D1F]"
          />
        </Field>
        <Field label="Link to it (optional)">
          <Input
            type="url"
            placeholder={SCHOOL_PAGES[platform]}
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
        </Field>
        <FormError text={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? "Checking..." : "Check and add"}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function LeadForm({
  item,
  gradeOptions,
  onCancel,
  onAdded,
}: {
  item: SocialFeedItem;
  gradeOptions: Array<{ id: string; name: string }>;
  onCancel: () => void;
  onAdded: (familyId: string | null) => Promise<void>;
}) {
  const [parentName, setParentName] = useState(item.authorName ?? "");
  const [phone, setPhone] = useState(
    item.detected.phone ? formatPhoneDisplay(item.detected.phone) : ""
  );
  const [email, setEmail] = useState(item.detected.email ?? "");
  const [childName, setChildName] = useState(item.detected.childName ?? "");
  const [gradeId, setGradeId] = useState(item.detected.gradeId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<PossibleFamilyMatch[]>([]);

  async function submit(resolution?: { duplicateResolution: string; attachFamilyId?: string }) {
    setSaving(true);
    setError(null);
    const { ok, status, data } = await post(`/api/social/${item.id}`, {
      action: "add_to_pipeline",
      parentName,
      phone,
      email,
      childName,
      gradeId: gradeId || null,
      ...resolution,
    });
    setSaving(false);
    if (ok) return onAdded(data.familyId ?? null);
    if (status === 409 && Array.isArray(data.matches)) setMatches(data.matches);
    else setError(data.error ?? "Could not add this.");
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-3 border-t border-[#E8E8ED] pt-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Parent's name">
          <Input required value={parentName} onChange={(e) => setParentName(e.target.value)} />
        </Field>
        <Field label="Phone (if you have it)">
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Email (if you have it)">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Child's name (if you have it)">
          <Input value={childName} onChange={(e) => setChildName(e.target.value)} />
        </Field>
        <Field label="Grade">
          <Select value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
            <option value="">Not known yet</option>
            {gradeOptions.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {matches.length > 0 && (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] p-3 text-[13px] text-[#1D1D1F]">
          <strong className="font-semibold">You may already know this family.</strong>
          {matches.map((m) => (
            <div key={m.familyId} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {m.displayName} · {m.guardianSummary} · {m.reason}
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() =>
                  submit({ duplicateResolution: "attach", attachFamilyId: m.familyId })
                }
              >
                Same family
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            className="self-start"
            disabled={saving}
            onClick={() => submit({ duplicateResolution: "separate" })}
          >
            Different family, add as new
          </Button>
        </div>
      )}
      <FormError text={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? "Adding..." : "Add to pipeline"}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
