"use client";

import React, { useEffect, useState } from "react";
import { Input } from "@/components/ui/primitives";
import { formatPhoneDisplay } from "@/lib/format";
import type { RequestFamilyOption } from "@/server/services/data-request-service";

/** Finds a family by name, phone, email, child or reference. */
export function FamilyPicker({
  id,
  onPick,
}: {
  id: string;
  onPick: (family: RequestFamilyOption) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RequestFamilyOption[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/data-requests/families?q=${encodeURIComponent(q)}`, {
          signal: abort.signal,
        });
        if (!res.ok) throw new Error();
        setResults((await res.json()).families);
        setFailed(false);
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);

  return (
    <div>
      <Input
        id={id}
        type="search"
        autoComplete="off"
        placeholder="Name, phone, email, child or reference"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div role="status">
        {failed && (
          <p className="mt-2 mb-0 text-[13px] text-[#C4251D]">Could not search. Please try again.</p>
        )}
        {!failed && results?.length === 0 && (
          <p className="mt-2 mb-0 text-[13px] text-[#777777]">No family matches that search.</p>
        )}
      </div>
      {!failed && results && results.length > 0 && (
        <ul className="list-none m-0 mt-2 p-0 rounded-[8px] border border-[#E8E8ED] divide-y divide-[#E8E8ED] overflow-hidden">
          {results.map((f) => (
            <li key={f.familyId}>
              <button
                type="button"
                onClick={() => onPick(f)}
                className="w-full min-h-[48px] px-3.5 py-2 text-left bg-white hover:bg-[#EDF2FC] border-0 cursor-pointer"
              >
                <span className="block text-[14px] font-semibold text-[#1D1D1F]">
                  {f.displayName}
                </span>
                <span className="block text-[12px] leading-[18px] text-[#777777]">
                  {[
                    ...f.guardians.map((g) =>
                      [g.name, g.phone && formatPhoneDisplay(g.phone)].filter(Boolean).join(", ")
                    ),
                    f.children.length > 0 && `Children: ${f.children.join(", ")}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
