"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download } from "lucide-react";
import { Button, Card, Input } from "@/components/ui/primitives";
import { CopyLinkButton } from "@/components/qr/CopyLinkButton";
import { formatPhoneDisplay } from "@/lib/format";
import { EMAIL_PROBLEM_LABELS, type ReferralCodeRow } from "@/lib/parent-import";
import { ParentImportCard } from "./ParentImportCard";

interface CodeList {
  rows: ReferralCodeRow[];
  total: number;
}

export function ReferralCodesClient({ initial }: { initial: CodeList }) {
  const [list, setList] = useState(initial);
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(q: string) {
    setError(null);
    try {
      const res = await fetch(`/api/referral-codes?q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error();
      setList(await res.json());
      setSearched(q);
    } catch {
      setError("Could not load referral codes. Please try again.");
    }
  }

  async function remove(guardianId: string) {
    setConfirmId(null);
    setError(null);
    try {
      const res = await fetch(`/api/referral-codes/${guardianId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not remove this parent.");
        return;
      }
      await load(searched);
    } catch {
      setError("Could not remove this parent. Please try again.");
    }
  }

  return (
    <div className="flex flex-col gap-5 max-w-[1180px]">
      <div>
        <Link href="/families" className="inline-flex items-center gap-1.5 text-[13px] font-medium no-underline">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to families
        </Link>
        <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0 mt-2">
          Referral codes
        </h1>
        <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-0">
          Current parents share their code or link, and enquiries that use it are credited to them.
        </p>
      </div>

      <ParentImportCard
        onImported={() => {
          setQuery("");
          void load("");
        }}
      />

      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <form
            className="flex flex-1 min-w-[240px] max-w-[460px] items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void load(query.trim());
            }}
          >
            <div className="flex-1">
              <label htmlFor="code-search" className="block text-[14px] font-medium mb-1.5">
                Find a parent
              </label>
              <Input
                id="code-search"
                type="search"
                placeholder="Name, phone, email or code"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Button type="submit" variant="secondary" className="!min-h-[48px]">
              Search
            </Button>
          </form>
          <a
            href="/api/referral-codes/export"
            download
            className="inline-flex items-center gap-2 min-h-[48px] text-[14px] font-medium no-underline"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Download all codes (Excel)
          </a>
        </div>

        {error && (
          <div role="alert" className="mt-3 px-3.5 py-2.5 rounded-[8px] text-[13px] bg-[#FDECEA] text-[#C4251D]">
            {error}
          </div>
        )}

        <p role="status" className="mt-4 mb-0 text-[13px] text-[#777777]">
          {list.total === 0
            ? searched
              ? "No parent matches that search."
              : "No parent has a referral code yet."
            : `${list.total} ${list.total === 1 ? "parent" : "parents"}` +
              (list.total > list.rows.length
                ? `, showing the first ${list.rows.length}. Search to find others.`
                : "")}
        </p>

        <ul className="list-none m-0 mt-1 p-0 divide-y divide-[#E8E8ED]">
          {list.rows.map((r) => (
            <li
              key={r.guardianId}
              className="py-3 grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_11.5rem] sm:items-center"
            >
              <div className="min-w-0">
                <Link href={`/families/${r.familyId}`} className="text-[14px] font-semibold no-underline break-words">
                  {r.name}
                </Link>
                <div className="text-[12px] leading-[18px] text-[#777777] break-words">
                  {[r.phone && formatPhoneDisplay(r.phone), r.email].filter(Boolean).join(" · ")}
                </div>
                {r.emailProblem && (
                  <div className="text-[12px] leading-[18px] font-medium text-[#2457C5]">
                    {EMAIL_PROBLEM_LABELS[r.emailProblem]}
                  </div>
                )}
              </div>
              <div className="text-[14px] font-semibold tracking-wide select-all">{r.code}</div>
              <div className="text-[13px] text-[#777777]">
                Referred {r.referredFamilies} {r.referredFamilies === 1 ? "family" : "families"}
              </div>
              <div className="flex items-center gap-4">
                <CopyLinkButton link={r.link} label={`Copy referral link for ${r.name}`} />
                {r.canRemove &&
                  (confirmId === r.guardianId ? (
                    <button
                      type="button"
                      onClick={() => remove(r.guardianId)}
                      className="min-h-[32px] text-[13px] font-medium text-[#C4251D] bg-transparent border-0 p-0 cursor-pointer"
                    >
                      Delete for good?
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`Remove ${r.name}`}
                      onClick={() => setConfirmId(r.guardianId)}
                      className="min-h-[32px] text-[13px] font-medium text-[#777777] hover:text-[#1D1D1F] bg-transparent border-0 p-0 cursor-pointer"
                    >
                      Remove
                    </button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
