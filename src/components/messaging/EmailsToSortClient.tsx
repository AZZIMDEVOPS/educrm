"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatDateTimeNairobi } from "@/lib/format";
import type { PossibleFamilyMatch } from "@/server/services/dedup-service";

type SortTab = "needs_matching" | "filtered" | "failed";

interface CandidateFamily {
  id: string;
  displayName: string;
  ownerName: string;
  childrenSummary: string[];
}

interface AttachmentSummary {
  id: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  status: string;
  blockReason: string | null;
  virusScanned: boolean;
}

interface SortEmailItem {
  id: string;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  bodyText: string | null;
  receivedAt: string;
  status: string;
  filterReason: string | null;
  failureCount: number;
  lastError: string | null;
  referenceHint: string | null;
  stopWordHint?: boolean;
  contentPurgedAt: string | null;
  waitingWorkingMins: number;
  targetDueAt: string;
  isOverdue: boolean;
  isApproaching: boolean;
  attachments?: AttachmentSummary[];
  candidates: CandidateFamily[];
}

interface SortCounts {
  needsMatching: number;
  filtered: number;
  failed: number;
  totalActionable: number;
}

interface FamilySearchHit {
  id: string;
  displayName: string;
  primaryGuardianName: string;
  primaryPhone: string;
  ownerName: string;
  children: Array<{ childName: string; reference: string }>;
}

const FILTER_REASON_LABELS: Record<string, string> = {
  own_message: "Own outbound message",
  out_of_office: "Out of office / automatic reply",
  auto_reply: "Automatic reply",
  newsletter_bulk: "Newsletter / bulk email",
  no_reply_sender: "No-reply sender address",
  unmatched_bounce: "Unmatched bounce notice",
  spam: "Flagged as spam",
};

function isNoReplyLike(email: string): boolean {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  return /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|bounces|newsletter|notifications?|automated|noreply-)/i.test(
    local
  );
}

function formatWorkingAge(mins: number): string {
  if (mins < 60) return `${mins} min waiting`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} hr ${m} min waiting` : `${h} hr waiting`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EmailsToSortClient({
  initialTab = "needs_matching",
  gradeOptions = [],
}: {
  initialTab?: SortTab;
  gradeOptions?: Array<{ id: string; name: string }>;
}) {
  const [tab, setTab] = useState<SortTab>(initialTab);
  const [items, setItems] = useState<SortEmailItem[]>([]);
  const [counts, setCounts] = useState<SortCounts>({
    needsMatching: 0,
    filtered: 0,
    failed: 0,
    totalActionable: 0,
  });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    tone: "ok" | "err";
    text: string;
    href?: string;
    linkLabel?: string;
  } | null>(null);

  // Part 1 #5 & Fix 8: Family search for Needs matching (with "No family found" empty state)
  const [searchQueryByEmail, setSearchQueryByEmail] = useState<Record<string, string>>({});
  const [searchHitsByEmail, setSearchHitsByEmail] = useState<Record<string, FamilySearchHit[]>>({});
  const [searchedEmails, setSearchedEmails] = useState<Record<string, boolean>>({});
  const [searchingEmailId, setSearchingEmailId] = useState<string | null>(null);

  // Part 1 #4 & Fix 1: Short "Make this an enquiry" form + duplicate check
  const [promoteFormId, setPromoteFormId] = useState<string | null>(null);
  const [promoteParentName, setPromoteParentName] = useState("");
  const [promoteEmail, setPromoteEmail] = useState("");
  const [promotePhone, setPromotePhone] = useState("");
  const [promoteChildName, setPromoteChildName] = useState("");
  const [promoteGradeId, setPromoteGradeId] = useState("");
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [promoteMatches, setPromoteMatches] = useState<PossibleFamilyMatch[]>([]);

  const load = useCallback(async (activeTab: SortTab) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/inbound-emails?tab=${activeTab}`);
      if (res.ok) {
        const j = await res.json();
        setItems(j.items ?? []);
        if (j.counts) setCounts(j.counts);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(tab);
  }, [tab, load]);

  async function runAction(
    id: string,
    payload: Record<string, unknown>,
    okText: string
  ): Promise<boolean> {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await fetch(`/api/inbound-emails/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409 && Array.isArray(j.matches)) {
        setPromoteMatches(j.matches);
        setPromoteError(null);
        return false;
      }
      if (!res.ok) {
        const msg = j.error ?? "Action failed.";
        if (payload.action === "promote" && promoteFormId === id) {
          setPromoteError(msg);
        } else {
          setBanner({ tone: "err", text: msg });
        }
        return false;
      }
      const createdFamilyId = j.email?.familyId as string | undefined;
      setBanner({
        tone: "ok",
        text: okText,
        href: createdFamilyId ? `/families/${createdFamilyId}` : undefined,
        linkLabel: createdFamilyId ? "Open family record" : undefined,
      });
      setPromoteFormId(null);
      setPromoteError(null);
      setPromoteMatches([]);
      await load(tab);
      return true;
    } finally {
      setBusyId(null);
    }
  }

  async function searchFamilies(emailId: string, query: string) {
    const q = query.trim();
    if (!q) {
      setSearchHitsByEmail((prev) => ({ ...prev, [emailId]: [] }));
      return;
    }
    setSearchingEmailId(emailId);
    try {
      const res = await fetch(`/api/families?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const j = await res.json();
        setSearchHitsByEmail((prev) => ({
          ...prev,
          [emailId]: (j.families ?? []).slice(0, 6),
        }));
        setSearchedEmails((prev) => ({ ...prev, [emailId]: true }));
      }
    } finally {
      setSearchingEmailId(null);
    }
  }

  function openFilteredPromoteForm(item: SortEmailItem) {
    setPromoteFormId(item.id);
    setPromoteError(null);
    const blockedAddr =
      isNoReplyLike(item.fromEmail) ||
      item.filterReason === "no_reply_sender" ||
      item.filterReason === "newsletter_bulk";
    setPromoteParentName(blockedAddr ? "" : item.fromName ?? "");
    // Part 1 #4: Never pre-fill a no-reply, bulk or own address
    setPromoteEmail(blockedAddr ? "" : item.fromEmail);
    setPromotePhone("");
    setPromoteChildName("");
    setPromoteGradeId("");
  }

  return (
    <div className="flex flex-col gap-5 max-w-[1040px]">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 text-[24px] leading-[32px] font-semibold text-[#1D1D1F]">
            Emails to sort
          </h1>
          <p className="m-0 mt-0.5 text-[14px] text-[#777777]">
            Review incoming emails that need matching, were filtered, or could not be read.
          </p>
        </div>
        <Link
          href="/my-day"
          className="inline-flex min-h-[40px] items-center rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
        >
          Back to My day
        </Link>
      </header>

      <div className="flex flex-wrap gap-2 border-b border-[#E8E8ED] pb-3" role="tablist">
        {(
          [
            { key: "needs_matching", label: `Needs matching (${counts.needsMatching})` },
            { key: "filtered", label: `Filtered (${counts.filtered})` },
            { key: "failed", label: `Could not be read (${counts.failed})` },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-[42px] rounded-[8px] px-4 text-[14px] font-medium cursor-pointer ${
              tab === t.key
                ? "bg-[#7720E9] text-white"
                : "border border-[#D2D2DA] bg-white text-[#1D1D1F] hover:bg-[#F5F5F7]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          role={banner.tone === "err" ? "alert" : "status"}
          className={`rounded-[10px] border px-4 py-3 text-[13px] flex flex-wrap items-center gap-2 ${
            banner.tone === "err"
              ? "border-[#F3C4C0] bg-[#FDECEA] text-[#C4251D]"
              : "border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F]"
          }`}
        >
          <span>{banner.text}</span>
          {banner.href && (
            <Link href={banner.href} className="font-semibold underline text-[#7720E9]">
              {banner.linkLabel ?? "Open"}
            </Link>
          )}
        </div>
      )}

      {loading ? (
        <p className="text-[14px] text-[#777777]">Loading emails...</p>
      ) : items.length === 0 ? (
        <div className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-6 text-[14px] text-[#777777]">
          Nothing in this tab right now.
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {items.map((item) => {
            const isBusy = busyId === item.id;
            const searchQuery = searchQueryByEmail[item.id] ?? "";
            const searchHits = searchHitsByEmail[item.id] ?? [];
            const isOwnMessage = item.filterReason === "own_message";
            const attachments = item.attachments ?? [];

            return (
              <article
                key={item.id}
                className="rounded-[16px] border border-[#E8E8ED] bg-white shadow-[var(--mec-shadow-xs)] p-5 flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-[15px] font-semibold text-[#1D1D1F]">{item.subject}</div>
                    <div className="text-[13px] text-[#777777]">
                      From: <strong className="text-[#1D1D1F]">{item.fromName || item.fromEmail}</strong>{" "}
                      ({item.fromEmail}) · Received {formatDateTimeNairobi(item.receivedAt)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tab === "needs_matching" && (
                      <span
                        className={`rounded-[6px] px-2.5 py-1 text-[12px] font-medium ${
                          item.isOverdue
                            ? "bg-[#FDECEA] text-[#C4251D]"
                            : item.isApproaching
                              ? "bg-[#EDF2FC] text-[#2457C5]"
                              : "bg-[#F3ECFD] text-[#7720E9]"
                        }`}
                      >
                        {item.isOverdue
                          ? `Over target · ${formatWorkingAge(item.waitingWorkingMins)}`
                          : formatWorkingAge(item.waitingWorkingMins)}
                      </span>
                    )}
                    {item.filterReason && (
                      <span className="rounded-[6px] bg-[#EFEFF4] px-2.5 py-1 text-[12px] font-medium text-[#777777]">
                        {FILTER_REASON_LABELS[item.filterReason] ?? item.filterReason}
                      </span>
                    )}
                    {item.referenceHint && (
                      <span className="rounded-[6px] bg-[#EDF2FC] px-2.5 py-1 text-[12px] font-medium text-[#2457C5]">
                        Subject hint: {item.referenceHint}
                      </span>
                    )}
                  </div>
                </div>

                {item.stopWordHint && (
                  <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3 py-2 text-[12px] text-[#2457C5]">
                    This parent may want to stop emails. Check before you reply.
                  </div>
                )}

                {item.lastError && tab === "failed" && (
                  <div className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[12px] text-[#C4251D]">
                    Failed {item.failureCount} times: {item.lastError}
                  </div>
                )}

                {item.contentPurgedAt ? (
                  <p className="m-0 text-[13px] italic text-[#777777]">
                    Filtered email content was deleted after 30 days (ID, date, and reason kept).
                  </p>
                ) : (
                  <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 text-[13px] leading-[20px] text-[#1D1D1F] whitespace-pre-wrap break-words max-h-[220px] overflow-y-auto">
                    {item.bodyText || "(Empty message)"}
                  </div>
                )}

                {attachments.length > 0 && (
                  <div className="rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3 flex flex-col gap-2">
                    <div className="text-[12px] font-semibold uppercase tracking-wide text-[#777777]">
                      Attachments ({attachments.length})
                    </div>
                    {attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#E8E8ED] bg-white px-3 py-2 text-[13px]"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-[#1D1D1F]">{att.originalFilename}</span>{" "}
                          <span className="text-[12px] text-[#777777]">
                            ({formatBytes(att.sizeBytes)})
                          </span>
                          {!att.virusScanned && att.status === "unfiled" && (
                            <span className="ml-2 rounded-[4px] bg-[#EDF2FC] px-1.5 py-0.5 text-[11px] font-medium text-[#2457C5]">
                              Not virus-scanned
                            </span>
                          )}
                          {att.status === "blocked" && att.blockReason && (
                            <div className="text-[12px] text-[#C4251D] mt-0.5">
                              Blocked: {att.blockReason}
                            </div>
                          )}
                        </div>
                        {att.status === "unfiled" && (
                          <div className="flex items-center gap-2">
                            <a
                              href={`/api/inbound-attachments/${att.id}/file`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[12px] font-medium text-[#7720E9] underline"
                            >
                              Preview
                            </a>
                            <a
                              href={`/api/inbound-attachments/${att.id}/file?download=1`}
                              className="text-[12px] font-medium text-[#2457C5] underline"
                            >
                              Download
                            </a>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {tab === "needs_matching" && item.candidates.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="text-[12px] font-semibold uppercase tracking-wide text-[#777777]">
                      Possible matching families
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {item.candidates.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-[10px] border border-[#D2D2DA] bg-white p-3 flex flex-col justify-between gap-2"
                        >
                          <div>
                            <Link
                              href={`/families/${c.id}`}
                              className="text-[14px] font-semibold text-[#7720E9] underline"
                            >
                              {c.displayName}
                            </Link>
                            <div className="text-[12px] text-[#777777]">Owner: {c.ownerName}</div>
                            {c.childrenSummary.length > 0 && (
                              <div className="text-[12px] text-[#1D1D1F] mt-1">
                                {c.childrenSummary.join(" · ")}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                item.id,
                                { action: "attach", familyId: c.id },
                                `Email attached to ${c.displayName}.`
                              )
                            }
                            className="min-h-[38px] rounded-[8px] bg-[#7720E9] px-3 text-[13px] font-medium text-white hover:bg-[#4A1296] disabled:opacity-60 cursor-pointer self-start"
                          >
                            Attach to this family
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Part 1 #5: Search by name, phone, email or reference instead of family ID */}
                {tab === "needs_matching" && !item.contentPurgedAt && (
                  <div className="flex flex-col gap-2 rounded-[8px] border border-[#E8E8ED] bg-[#FAFAFC] p-3">
                    <label
                      htmlFor={`find-fam-${item.id}`}
                      className="text-[12px] font-medium text-[#1D1D1F]"
                    >
                      Find another family to attach this email to
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        id={`find-fam-${item.id}`}
                        type="search"
                        placeholder="Search by name, phone, email or reference..."
                        value={searchQuery}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSearchQueryByEmail((prev) => ({ ...prev, [item.id]: val }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void searchFamilies(item.id, searchQuery);
                          }
                        }}
                        className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] flex-1 min-w-[220px]"
                      />
                      <button
                        type="button"
                        disabled={searchingEmailId === item.id || !searchQuery.trim()}
                        onClick={() => void searchFamilies(item.id, searchQuery)}
                        className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-60 cursor-pointer"
                      >
                        {searchingEmailId === item.id ? "Searching..." : "Search"}
                      </button>
                    </div>
                    {searchHits.length > 0 ? (
                      <div className="flex flex-col gap-1.5 pt-1">
                        {searchHits.map((hit) => (
                          <div
                            key={hit.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#D2D2DA] bg-white px-3 py-2 text-[13px]"
                          >
                            <div>
                              <strong className="text-[#1D1D1F]">{hit.displayName}</strong>
                              <span className="text-[#777777]">
                                {" "}
                                · {hit.primaryGuardianName}
                                {hit.primaryPhone ? ` · ${hit.primaryPhone}` : " · No phone number yet"}
                                {" · "}Owner: {hit.ownerName || "Unassigned"}
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(
                                  item.id,
                                  { action: "attach", familyId: hit.id },
                                  `Email attached to ${hit.displayName}.`
                                )
                              }
                              className="min-h-[34px] rounded-[6px] bg-[#7720E9] px-3 text-[12px] font-medium text-white hover:bg-[#4A1296] disabled:opacity-60 cursor-pointer"
                            >
                              Attach
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : searchedEmails[item.id] ? (
                      <p className="m-0 pt-1 text-[12px] text-[#777777]">No family found.</p>
                    ) : null}
                  </div>
                )}

                {/* Part 1 #4: Short form for Filtered "Make this an enquiry" */}
                {promoteFormId === item.id && (
                  <div className="rounded-[10px] border border-[#D2D2DA] bg-[#FAFAFC] p-4 flex flex-col gap-3">
                    <div className="text-[14px] font-semibold text-[#1D1D1F]">
                      Create a new enquiry from this email
                    </div>
                    <p className="m-0 text-[12px] text-[#777777]">
                      Enter the parent&apos;s real contact details from the message. A no-reply, bulk or school address cannot be saved as a parent&apos;s email.
                    </p>
                    {promoteError && (
                      <div className="rounded-[8px] border border-[#F3C4C0] bg-[#FDECEA] px-3 py-2 text-[12px] text-[#C4251D]">
                        {promoteError}
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                        Parent&apos;s name
                        <input
                          type="text"
                          value={promoteParentName}
                          onChange={(e) => setPromoteParentName(e.target.value)}
                          placeholder="e.g. Jane Wanjiku"
                          className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] font-normal"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                        Parent&apos;s email (email or phone required)
                        <input
                          type="email"
                          value={promoteEmail}
                          onChange={(e) => setPromoteEmail(e.target.value)}
                          placeholder="parent@example.invalid"
                          className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] font-normal"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                        Parent&apos;s phone number (email or phone required)
                        <input
                          type="tel"
                          value={promotePhone}
                          onChange={(e) => setPromotePhone(e.target.value)}
                          placeholder="0712 345 678"
                          className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] font-normal"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                        Child&apos;s name
                        <input
                          type="text"
                          value={promoteChildName}
                          onChange={(e) => setPromoteChildName(e.target.value)}
                          placeholder="e.g. Samuel"
                          className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] font-normal"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
                        Grade wanted
                        <select
                          value={promoteGradeId}
                          onChange={(e) => setPromoteGradeId(e.target.value)}
                          className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3 text-[14px] font-normal"
                        >
                          <option value="">Not chosen yet</option>
                          {gradeOptions.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {/* Fix 1: "We may already know this family" panel */}
                    {promoteMatches.length > 0 && (
                      <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] p-3 flex flex-col gap-2">
                        <div className="text-[13px] font-semibold text-[#2457C5]">
                          We may already know this family
                        </div>
                        <p className="m-0 text-[12px] text-[#2457C5]">
                          This phone number or email matches an existing family. Attach this email to them or create a separate family (flagged as a possible match).
                        </p>
                        {promoteMatches.map((m) => (
                          <div
                            key={m.familyId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#C7D7F5] bg-white px-3 py-2 text-[12px]"
                          >
                            <div className="min-w-0 flex-1">
                              <strong className="text-[#1D1D1F]">
                                {m.displayName ?? "Existing family on file"}
                              </strong>
                              {m.guardianSummary ? (
                                <span className="text-[#1D1D1F]"> · {m.guardianSummary}</span>
                              ) : null}
                              <div className="text-[#777777]">
                                Owner: {m.ownerName || "Unassigned"}
                                {m.childrenSummary.length > 0
                                  ? ` · Children: ${m.childrenSummary.join(", ")}`
                                  : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(
                                  item.id,
                                  {
                                    action: "promote",
                                    parentName: promoteParentName,
                                    email: promoteEmail || null,
                                    phone: promotePhone || null,
                                    childName: promoteChildName || null,
                                    gradeId: promoteGradeId || null,
                                    duplicateResolution: "attach",
                                    attachFamilyId: m.familyId,
                                  },
                                  `Email attached to ${m.displayName ?? "the existing family"}.`
                                )
                              }
                              className="min-h-[34px] rounded-[6px] bg-[#7720E9] px-3 text-[12px] font-medium text-white cursor-pointer"
                            >
                              Attach to this family
                            </button>
                          </div>
                        ))}
                        <div>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                item.id,
                                {
                                  action: "promote",
                                  parentName: promoteParentName,
                                  email: promoteEmail || null,
                                  phone: promotePhone || null,
                                  childName: promoteChildName || null,
                                  gradeId: promoteGradeId || null,
                                  duplicateResolution: "separate",
                                },
                                "Created a separate family (flagged as possible match)."
                              )
                            }
                            className="min-h-[34px] rounded-[6px] border border-[#D2D2DA] bg-white px-3 text-[12px] font-medium text-[#1D1D1F] cursor-pointer"
                          >
                            Create a separate family
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            item.id,
                            {
                              action: "promote",
                              parentName: promoteParentName,
                              email: promoteEmail || null,
                              phone: promotePhone || null,
                              childName: promoteChildName || null,
                              gradeId: promoteGradeId || null,
                            },
                            "New enquiry created from filtered email."
                          )
                        }
                        className="min-h-[40px] rounded-[8px] bg-[#7720E9] px-4 text-[13px] font-medium text-white hover:bg-[#4A1296] disabled:opacity-60 cursor-pointer"
                      >
                        {isBusy ? "Saving..." : "Create enquiry"}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setPromoteFormId(null);
                          setPromoteError(null);
                          setPromoteMatches([]);
                        }}
                        className="min-h-[40px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {/* Part 1 #6: Own outbound messages have NO "Make this an enquiry" button */}
                  {(tab === "needs_matching" || (tab === "filtered" && !isOwnMessage)) &&
                    !item.contentPurgedAt &&
                    promoteFormId !== item.id && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          if (tab === "filtered") {
                            openFilteredPromoteForm(item);
                          } else {
                            void runAction(
                              item.id,
                              { action: "promote" },
                              "New enquiry created from this email."
                            );
                          }
                        }}
                        className="min-h-[38px] rounded-[8px] border border-[#7720E9] bg-white px-3.5 text-[13px] font-medium text-[#7720E9] hover:bg-[#F3ECFD] disabled:opacity-60 cursor-pointer"
                      >
                        Make this an enquiry
                      </button>
                    )}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(
                        item.id,
                        { action: "dismiss", reason: "Dismissed from Emails to sort" },
                        "Email dismissed."
                      )
                    }
                    className="min-h-[38px] rounded-[10px] border border-[#D2D2DA] bg-white px-3.5 text-[13px] font-medium text-[#777777] hover:bg-[#F5F5F7] disabled:opacity-60 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
