"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button, Card, Input, Select, StatusPill } from "@/components/ui/primitives";
import {
  DATA_REQUEST_DUE_DAYS,
  DATA_REQUEST_TYPES,
  dataRequestPill,
  dataRequestType,
  RECEIVED_VIA,
} from "@/lib/data-requests";
import { formatDateNairobi } from "@/lib/format";
import type { DataRequestRow, RequestFamilyOption } from "@/server/services/data-request-service";
import { FamilyPicker } from "./FamilyPicker";

const labelClass = "block text-[14px] font-medium mb-1.5";

export function DataRequestsClient({
  view,
  list,
  canManage,
  today,
  startWithFamily,
}: {
  view: "open" | "closed";
  list: { rows: DataRequestRow[]; openCount: number; closedCount: number };
  canManage: boolean;
  today: string;
  startWithFamily: RequestFamilyOption | null;
}) {
  const [adding, setAdding] = useState(Boolean(startWithFamily));

  return (
    <div className="flex flex-col gap-5 max-w-[1000px]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[640px]">
          <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
            Data requests
          </h1>
          <p className="text-[14px] leading-[22px] text-[#777777] mt-1 mb-0">
            Parents can ask to see, correct, delete or take away their data, or object to its use.
            Each request is due {DATA_REQUEST_DUE_DAYS} days after it arrives.
          </p>
        </div>
        {canManage && !adding && (
          <Button type="button" onClick={() => setAdding(true)}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            Record a request
          </Button>
        )}
      </div>

      {!canManage && (
        <p className="m-0 px-4 py-3 rounded-[10px] bg-[#EDF2FC] text-[#2457C5] text-[13px]">
          You can follow these requests. A Super Admin records and handles them.
        </p>
      )}

      {adding && (
        <NewRequestForm
          today={today}
          startWithFamily={startWithFamily}
          onCancel={() => setAdding(false)}
        />
      )}

      <Card>
        <nav aria-label="Which requests" className="flex gap-2">
          {(
            [
              ["open", `Open (${list.openCount})`, "/data-requests"],
              ["closed", `Closed (${list.closedCount})`, "/data-requests?show=closed"],
            ] as const
          ).map(([key, label, href]) => (
            <Link
              key={key}
              href={href}
              aria-current={view === key ? "page" : undefined}
              className={`inline-flex items-center min-h-[40px] px-3.5 rounded-[8px] border text-[13px] font-medium no-underline ${
                view === key
                  ? "bg-[#2457C5] border-[#2457C5] text-white hover:text-white"
                  : "bg-white border-[#D2D2DA] text-[#1D1D1F] hover:text-[#1D1D1F] hover:bg-[#F5F5F7]"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>

        {list.rows.length === 0 ? (
          <p className="mt-4 mb-0 text-[14px] text-[#777777]">
            {view === "open" ? "No open requests." : "No closed requests yet."}
          </p>
        ) : (
          <ul className="list-none m-0 mt-2 p-0 divide-y divide-[#E8E8ED]">
            {list.rows.map((r) => {
              const pill = dataRequestPill(r);
              return (
                <li key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <Link
                      href={`/data-requests/${r.id}`}
                      className="text-[14px] font-semibold no-underline break-words"
                    >
                      {r.requesterName}: {dataRequestType(r.type).label.toLowerCase()}
                    </Link>
                    <div className="text-[12px] leading-[18px] text-[#777777]">
                      Arrived {formatDateNairobi(r.receivedAt)} ·{" "}
                      {r.completedAt
                        ? `Closed ${formatDateNairobi(r.completedAt)}`
                        : `Due ${formatDateNairobi(r.dueAt)}`}{" "}
                      · {r.ownerName ?? "No one assigned"}
                    </div>
                  </div>
                  <StatusPill tone={pill.tone} label={pill.label} />
                </li>
              );
            })}
          </ul>
        )}
        {list.rows.length < (view === "open" ? list.openCount : list.closedCount) && (
          <p className="mt-3 mb-0 text-[13px] text-[#777777]">
            Showing the first {list.rows.length}.
          </p>
        )}
      </Card>
    </div>
  );
}

function NewRequestForm({
  today,
  startWithFamily,
  onCancel,
}: {
  today: string;
  startWithFamily: RequestFamilyOption | null;
  onCancel: () => void;
}) {
  const router = useRouter();
  const firstGuardian = startWithFamily?.guardians[0];
  const [family, setFamily] = useState(startWithFamily);
  const [guardianId, setGuardianId] = useState(firstGuardian?.id ?? "");
  const [name, setName] = useState(firstGuardian?.name ?? "");
  const [contact, setContact] = useState(firstGuardian?.phone ?? firstGuardian?.email ?? "");
  const [type, setType] = useState("");
  const [receivedVia, setReceivedVia] = useState("");
  const [receivedOn, setReceivedOn] = useState(today);
  const [details, setDetails] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function chooseGuardian(from: RequestFamilyOption, id: string) {
    setGuardianId(id);
    const guardian = from.guardians.find((g) => g.id === id);
    if (!guardian) return;
    setName(guardian.name);
    setContact(guardian.phone ?? guardian.email ?? "");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/data-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          requesterName: name,
          requesterContact: contact,
          receivedVia,
          receivedOn,
          details,
          familyId: family?.familyId ?? null,
          guardianId: guardianId || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Could not save the request.");
        setSaving(false);
        return;
      }
      router.push(`/data-requests/${json.id}`);
    } catch {
      setError("Could not reach the server. Please try again.");
      setSaving(false);
    }
  }

  const chosenType = DATA_REQUEST_TYPES.find((t) => t.key === type);

  return (
    <Card className="border-[#2457C5]">
      <h2 className="text-[17px] leading-[24px] font-semibold m-0 mb-4">Record a request</h2>
      <form onSubmit={save} className="flex flex-col gap-4">
        <div>
          <label htmlFor="dr-family" className={labelClass}>
            Family <span className="text-[#777777] font-normal">leave empty if you cannot find them</span>
          </label>
          {family ? (
            <div className="flex flex-wrap items-center justify-between gap-2 min-h-[48px] px-3.5 py-2 rounded-[8px] bg-[#EDF2FC] text-[14px]">
              <span>
                <strong className="font-semibold">{family.displayName}</strong>
                {family.children.length > 0 && ` (${family.children.join(", ")})`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setFamily(null);
                  setGuardianId("");
                }}
                className="min-h-[32px] bg-transparent border-0 p-0 text-[13px] font-medium text-[#2457C5] cursor-pointer"
              >
                Change
              </button>
            </div>
          ) : (
            <FamilyPicker
              id="dr-family"
              onPick={(f) => {
                setFamily(f);
                chooseGuardian(f, f.guardians[0]?.id ?? "");
              }}
            />
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {family && (
            <div>
              <label htmlFor="dr-guardian" className={labelClass}>
                Who is asking
              </label>
              <Select
                id="dr-guardian"
                value={guardianId}
                onChange={(e) => chooseGuardian(family, e.target.value)}
              >
                {family.guardians.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                <option value="">Someone else</option>
              </Select>
            </div>
          )}
          <div>
            <label htmlFor="dr-name" className={labelClass}>
              Their name
            </label>
            <Input id="dr-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label htmlFor="dr-contact" className={labelClass}>
              Phone or email
            </label>
            <Input id="dr-contact" required maxLength={160} value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="dr-type" className={labelClass}>
              What they are asking for
            </label>
            <Select id="dr-type" required value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Choose...</option>
              {DATA_REQUEST_TYPES.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="dr-via" className={labelClass}>
              How it arrived
            </label>
            <Select id="dr-via" required value={receivedVia} onChange={(e) => setReceivedVia(e.target.value)}>
              <option value="">Choose...</option>
              {RECEIVED_VIA.map((v) => (
                <option key={v.key} value={v.key}>
                  {v.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="dr-date" className={labelClass}>
              Date it arrived
            </label>
            <Input
              id="dr-date"
              type="date"
              required
              max={today}
              value={receivedOn}
              onChange={(e) => setReceivedOn(e.target.value)}
            />
          </div>
        </div>
        {chosenType && (
          <p className="m-0 text-[13px] leading-[20px] text-[#777777]">{chosenType.meaning}</p>
        )}

        <div>
          <label htmlFor="dr-details" className={labelClass}>
            What they said <span className="text-[#777777] font-normal">optional</span>
          </label>
          <textarea
            id="dr-details"
            rows={3}
            maxLength={2000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="Do not enter health or disciplinary information."
            className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]"
          />
        </div>

        {error && (
          <div role="alert" className="px-3.5 py-2.5 rounded-[8px] text-[13px] bg-[#FDECEA] text-[#C4251D]">
            {error}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save request"}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
