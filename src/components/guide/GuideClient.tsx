"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card, Input, Select } from "@/components/ui/primitives";
import { formatRoleLabel, type UserRole } from "@/server/auth/rbac";
import {
  ALL_ROLES,
  GUIDE_INTRO,
  GUIDE_MODULES,
  GUIDE_PRINCIPLES,
  GUIDE_ROLES,
  type GuideModule,
  type GuideStatus,
} from "@/content/guide";

const STATUS: Record<GuideStatus, { label: string; className: string }> = {
  live: { label: "Ready to use", className: "bg-[#E6F4EC] text-[#17613F]" },
  building: { label: "Being built", className: "bg-[#EDF2FC] text-[#2457C5]" },
  planned: { label: "Planned", className: "bg-[#EFEFF4] text-[#777777]" },
};

const LINK_CLASS =
  "inline-flex items-center min-h-[44px] px-4 rounded-[10px] border border-[#D2D2DA] bg-white text-[14px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7] whitespace-nowrap";

/** The part of a module that this role can use and that matches the search, or null. */
function visiblePart(m: GuideModule, role: UserRole | "all", query: string): GuideModule | null {
  if (role !== "all" && !m.roles.includes(role)) return null;
  const howTos = m.howTos.filter((h) => role === "all" || !h.roles || h.roles.includes(role));
  if (!query) return { ...m, howTos };

  const has = (...texts: string[]) => texts.join(" ").toLowerCase().includes(query);
  if (has(m.title, m.summary, ...(m.goodToKnow ?? []))) return { ...m, howTos };
  const matching = howTos.filter((h) => has(h.title, ...h.steps));
  return matching.length > 0 ? { ...m, howTos: matching } : null;
}

export function GuideClient({ role }: { role: UserRole }) {
  const [shownRole, setShownRole] = useState<UserRole | "all">(role);
  const [search, setSearch] = useState("");

  // The Guide link carries the section for the page it was opened from.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const query = search.trim().toLowerCase();
  const modules = GUIDE_MODULES.map((m) => visiblePart(m, shownRole, query)).filter(
    (m): m is GuideModule => m !== null
  );
  const rolesToExplain = shownRole === "all" ? ALL_ROLES : [shownRole];

  return (
    <div className="flex flex-col gap-5 max-w-[860px]">
      <header>
        <h1 className="m-0 text-[26px] leading-[34px] font-semibold">Guide</h1>
        <p className="m-0 mt-0.5 text-[14px] leading-[22px] text-[#777777]">
          What PREMIUM EDUCATIONAL INSTITUTION CRM does and how to use it.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-[1fr_260px]">
        <div>
          <label htmlFor="guide-search" className="block text-[12px] font-medium mb-1.5">
            Search the guide
          </label>
          <Input
            id="guide-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="For example: offer, visit, QR"
          />
        </div>
        <div>
          <label htmlFor="guide-role" className="block text-[12px] font-medium mb-1.5">
            Show the guide for
          </label>
          <Select
            id="guide-role"
            value={shownRole}
            onChange={(e) => setShownRole(e.target.value as UserRole | "all")}
          >
            {ALL_ROLES.map((r) => (
              <option key={r} value={r}>
                {formatRoleLabel(r)}
                {r === role ? " (you)" : ""}
              </option>
            ))}
            <option value="all">Everyone</option>
          </Select>
        </div>
      </div>

      {!query && (
        <>
          <Card>
            <h2 className="m-0 text-[17px] leading-[24px] font-semibold">About PREMIUM EDUCATIONAL INSTITUTION CRM</h2>
            {GUIDE_INTRO.map((p) => (
              <p key={p} className="m-0 mt-2 text-[14px] leading-[22px]">
                {p}
              </p>
            ))}
            <h3 className="m-0 mt-4 text-[14px] font-semibold">Rules it always follows</h3>
            <ul className="m-0 mt-1.5 pl-5 list-disc text-[14px] leading-[22px]">
              {GUIDE_PRINCIPLES.map((p) => (
                <li key={p} className="mt-1">
                  {p}
                </li>
              ))}
            </ul>
          </Card>

          {rolesToExplain.map((r) => (
            <Card key={r}>
              <h2 className="m-0 text-[17px] leading-[24px] font-semibold">{formatRoleLabel(r)}</h2>
              <p className="m-0 mt-1.5 text-[14px] leading-[22px]">{GUIDE_ROLES[r].does}</p>
              <h3 className="m-0 mt-4 text-[14px] font-semibold">Try this first</h3>
              <Steps steps={GUIDE_ROLES[r].firstLook} />
            </Card>
          ))}

          <nav aria-label="Guide contents">
            <h2 className="m-0 mb-2 text-[17px] leading-[24px] font-semibold">Parts of PREMIUM EDUCATIONAL INSTITUTION CRM</h2>
            <ul className="m-0 p-0 list-none grid gap-x-6 sm:grid-cols-2">
              {modules.map((m) => (
                <li key={m.id}>
                  <a
                    href={`#${m.id}`}
                    className="flex items-center justify-between gap-3 min-h-[44px] border-b border-[#E8E8ED] text-[14px] font-medium no-underline"
                  >
                    {m.title}
                    {m.status !== "live" && <StatusLabel status={m.status} />}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </>
      )}

      {modules.map((m) => (
        <ModuleCard key={m.id} module={m} viewerCanOpen={m.roles.includes(role)} expanded={!!query} />
      ))}

      {modules.length === 0 && (
        <p role="status" className="m-0 text-[14px]">
          Nothing in the guide matches “{search.trim()}”. Try another word, or show the guide for
          everyone.
        </p>
      )}
    </div>
  );
}

function ModuleCard({
  module: m,
  viewerCanOpen,
  expanded,
}: {
  module: GuideModule;
  viewerCanOpen: boolean;
  expanded: boolean;
}) {
  return (
    <section
      id={m.id}
      aria-labelledby={`${m.id}-title`}
      className="scroll-mt-20 md:scroll-mt-4 bg-white border border-[#E8E8ED] rounded-[16px] shadow-[var(--mec-shadow-xs)] p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-h-[44px]">
          <h2 id={`${m.id}-title`} className="m-0 text-[17px] leading-[24px] font-semibold">
            {m.title}
          </h2>
          <StatusLabel status={m.status} />
        </div>
        {m.href && viewerCanOpen && (
          <Link
            href={m.href}
            // The public form has no way back into PREMIUM EDUCATIONAL INSTITUTION CRM, so it opens beside it.
            target={m.id === "enquiry-form" ? "_blank" : undefined}
            className={LINK_CLASS}
          >
            {m.id === "enquiry-form" ? "Open the form in a new tab" : "Open"}
          </Link>
        )}
      </div>
      <p className="m-0 mt-1 text-[14px] leading-[22px]">{m.summary}</p>
      <p className="m-0 mt-1.5 text-[12px] text-[#777777]">
        {m.status === "live" ? "For" : "Will be for"}{" "}
        {m.roles.length === ALL_ROLES.length ? "everyone" : m.roles.map(formatRoleLabel).join(", ")}
      </p>

      {m.howTos.length > 0 && (
        <div className="mt-3 border-t border-[#E8E8ED]">
          {m.howTos.map((h) => (
            <details
              // Remounting applies `open` again when a search starts or ends.
              key={`${h.title}-${expanded}`}
              open={expanded || undefined}
              className="group border-b border-[#E8E8ED]"
            >
              <summary className="flex items-center gap-2 min-h-[44px] cursor-pointer list-none [&::-webkit-details-marker]:hidden text-[14px] font-medium text-[#7720E9]">
                <ChevronRight
                  className="w-4 h-4 shrink-0 group-open:rotate-90"
                  aria-hidden="true"
                />
                {h.title}
              </summary>
              <div className="pb-4 pl-6">
                <Steps steps={h.steps} />
              </div>
            </details>
          ))}
        </div>
      )}

      {m.goodToKnow && (
        <>
          <h3 className="m-0 mt-4 text-[14px] font-semibold">Good to know</h3>
          <ul className="m-0 mt-1 pl-5 list-disc text-[14px] leading-[22px]">
            {m.goodToKnow.map((g) => (
              <li key={g} className="mt-1">
                {g}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Steps({ steps }: { steps: string[] }) {
  if (steps.length === 1) return <p className="m-0 text-[14px] leading-[22px]">{steps[0]}</p>;
  return (
    <ol className="m-0 pl-5 list-decimal text-[14px] leading-[22px]">
      {steps.map((s) => (
        <li key={s} className="mt-1">
          {s}
        </li>
      ))}
    </ol>
  );
}

function StatusLabel({ status }: { status: GuideStatus }) {
  return (
    <span
      className={`inline-flex rounded-[6px] px-2.5 py-0.5 text-[12px] leading-[18px] font-medium whitespace-nowrap ${STATUS[status].className}`}
    >
      {STATUS[status].label}
    </span>
  );
}
