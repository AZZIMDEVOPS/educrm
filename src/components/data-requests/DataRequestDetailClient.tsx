"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, Download } from "lucide-react";
import { Button, Card, Input, Select, StatusPill } from "@/components/ui/primitives";
import { dataRequestPill, dataRequestType, isOpenRequest, RECEIVED_VIA } from "@/lib/data-requests";
import { formatDateNairobi, formatDateTimeNairobi } from "@/lib/format";
import type { DataRequestAction, DataRequestDetail } from "@/server/services/data-request-service";
import { FamilyPicker } from "./FamilyPicker";

const headingClass = "text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0";
const textareaClass =
  "w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] text-[#1D1D1F]";
const linkButtonClass =
  "min-h-[32px] bg-transparent border-0 p-0 text-[13px] font-medium text-[#7720E9] cursor-pointer";

export function DataRequestDetailClient({ request: r }: { request: DataRequestDetail }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [busy, setBusy] = useState<null | "saving" | "zip" | "pdf" | "json">(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [changingFamily, setChangingFamily] = useState(false);
  const [identityNote, setIdentityNote] = useState("");
  const [result, setResult] = useState<"completed" | "rejected">("completed");
  const [outcome, setOutcome] = useState("");

  const type = dataRequestType(r.type);
  const pill = dataRequestPill(r);
  const isOpen = isOpenRequest(r.status);
  const canAct = r.canManage && isOpen;
  const disabled = busy !== null || refreshing;
  const others = r.family?.guardians.filter((g) => g.id !== r.guardianId) ?? [];

  async function act(action: DataRequestAction, done: string) {
    setMessage(null);
    setBusy("saving");
    try {
      const res = await fetch(`/api/data-requests/${r.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setMessage({ ok: false, text: json.error ?? "Could not save the change." });
        return;
      }
      setMessage({ ok: true, text: done });
      setChangingFamily(false);
      setIdentityNote("");
      setOutcome("");
      startRefresh(() => router.refresh());
    } catch {
      setMessage({ ok: false, text: "Could not reach the server. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  // Fetched rather than linked, so that a refusal shows here instead of replacing the page
  async function download(format: "zip" | "pdf" | "json") {
    setMessage(null);
    setBusy(format);
    try {
      const res = await fetch(`/api/data-requests/${r.id}/export?format=${format}`);
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setMessage({ ok: false, text: json.error ?? "The download could not be made." });
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download =
        /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ??
        `family-data.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMessage({ ok: true, text: "Downloaded. Read it before you give it to the parent." });
      startRefresh(() => router.refresh());
    } catch {
      setMessage({ ok: false, text: "The download could not be made. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  const facts: Array<[string, React.ReactNode]> = [
    ["Contact", r.requesterContact],
    ["Arrived", `${formatDateNairobi(r.receivedAt)} by ${RECEIVED_VIA.find((v) => v.key === r.receivedVia)?.label.toLowerCase() ?? "another way"}`],
    ["Due", formatDateNairobi(r.dueAt)],
  ];

  return (
    <div className="flex flex-col gap-5 max-w-[860px]">
      <div>
        <Link
          href={isOpen ? "/data-requests" : "/data-requests?show=closed"}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium no-underline"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to data requests
        </Link>
        <div className="flex flex-wrap items-center gap-3 mt-2">
          <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0 break-words min-w-0">
            {r.requesterName}: {type.label.toLowerCase()}
          </h1>
          <StatusPill tone={pill.tone} label={pill.label} />
        </div>
      </div>

      {message && (
        <div
          role={message.ok ? "status" : "alert"}
          className={`px-4 py-3 rounded-[10px] text-[13px] ${
            message.ok ? "bg-[#E6F4EC] text-[#17613F]" : "bg-[#FDECEA] text-[#C4251D]"
          }`}
        >
          {message.text}
        </div>
      )}

      <Card>
        <h2 className={headingClass}>The request</h2>
        <dl className="m-0 mt-3 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-[14px]">
          {facts.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt className="text-[#777777]">{label}</dt>
              <dd className="m-0 break-words">{value}</dd>
            </React.Fragment>
          ))}
          <dt className="text-[#777777]">Handled by</dt>
          <dd className="m-0">
            {canAct && r.owners.length > 1 ? (
              <Select
                aria-label="Handled by"
                className="!min-h-[40px] max-w-[280px]"
                disabled={disabled}
                value={r.owners.some((o) => o.id === r.ownerId) ? r.ownerId! : ""}
                onChange={(e) =>
                  void act({ action: "assign", ownerId: e.target.value }, "Handed over.")
                }
              >
                <option value="" disabled>
                  Choose...
                </option>
                {r.owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            ) : (
              (r.ownerName ?? "No one assigned")
            )}
          </dd>
          <dt className="text-[#777777]">Family</dt>
          <dd className="m-0">
            {r.family && !changingFamily && (
              <span className="flex flex-wrap items-center gap-x-4">
                <Link href={`/families/${r.family.familyId}`} className="font-medium">
                  {r.family.displayName}
                </Link>
                {canAct && (
                  <button type="button" className={linkButtonClass} onClick={() => setChangingFamily(true)}>
                    Change
                  </button>
                )}
              </span>
            )}
            {!r.family && !canAct && "Not matched to a family"}
            {canAct && (!r.family || changingFamily) && (
              <>
                <FamilyPicker
                  id="dr-link-family"
                  onPick={(f) =>
                    void act(
                      {
                        action: "link_family",
                        familyId: f.familyId,
                        guardianId: f.guardians.find((g) => g.name === r.requesterName)?.id ?? null,
                      },
                      "Family chosen."
                    )
                  }
                />
                <label htmlFor="dr-link-family" className="block mt-1.5 text-[12px] text-[#777777]">
                  Search for the family this request is about.
                  {r.identityCheckedAt && " Choosing another one means checking identity again."}
                </label>
              </>
            )}
          </dd>
          {r.details && (
            <>
              <dt className="text-[#777777]">They said</dt>
              <dd className="m-0 whitespace-pre-wrap break-words">{r.details}</dd>
            </>
          )}
        </dl>
      </Card>

      {isOpen && (
        <Card>
          <h2 className={headingClass}>What to do</h2>
          <ol className="m-0 mt-3 pl-5 list-decimal flex flex-col gap-1.5 text-[14px] leading-[22px]">
            {type.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </Card>
      )}

      {(type.needsIdentityCheck || r.identityCheckedAt) && (
        <Card>
          <h2 className={headingClass}>Who is asking</h2>
          {r.identityCheckedAt ? (
            <p className="mt-2 mb-0 text-[14px] leading-[22px] flex items-start gap-2">
              <Check className="w-4 h-4 mt-[3px] shrink-0 text-[#17613F]" aria-hidden="true" />
              <span>
                Checked on {formatDateTimeNairobi(r.identityCheckedAt)}
                {r.identityCheckedBy && ` by ${r.identityCheckedBy}`}: {r.identityNote}
              </span>
            </p>
          ) : canAct ? (
            <form
              className="mt-2 flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void act({ action: "confirm_identity", note: identityNote }, "Identity check recorded.");
              }}
            >
              <label htmlFor="dr-identity" className="text-[14px] leading-[22px]">
                How did you check that this is really {r.requesterName}? Do not copy ID numbers here.
              </label>
              <Input
                id="dr-identity"
                required
                minLength={3}
                maxLength={500}
                value={identityNote}
                onChange={(e) => setIdentityNote(e.target.value)}
                placeholder="e.g. Called back on the number we hold"
              />
              <div>
                <Button type="submit" variant="secondary" disabled={disabled}>
                  Record identity check
                </Button>
              </div>
            </form>
          ) : (
            <p className="mt-2 mb-0 text-[14px] text-[#777777]">
              {isOpen ? "Not checked yet." : "Not checked."}
            </p>
          )}
        </Card>
      )}

      {canAct && type.includesExport && (
        <Card>
          <h2 className={headingClass}>The family&apos;s data</h2>
          {!r.family || !r.identityCheckedAt ? (
            <p className="mt-2 mb-0 text-[14px] leading-[22px] text-[#777777]">
              {r.family
                ? "You can download it once the identity check is recorded."
                : "Choose the family and record the identity check first."}
            </p>
          ) : (
            <>
              <p className="mt-2 mb-0 text-[14px] leading-[22px]">
                The ZIP holds a PDF to read, the same data as JSON for another system, and the
                documents. Staff names are left out of the lists but can appear inside notes.
              </p>
              {others.length > 0 && (
                <p className="mt-3 mb-0 px-3.5 py-2.5 rounded-[8px] bg-[#EDF2FC] text-[#2457C5] text-[13px] leading-[20px]">
                  This also holds details of {others.map((g) => g.name).join(" and ")}. If the
                  parents live apart, check with the school before you give it to one of them.
                </p>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button type="button" disabled={disabled} onClick={() => void download("zip")}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {busy === "zip" ? "Preparing..." : "Download everything (ZIP)"}
                </Button>
                <Button type="button" variant="secondary" disabled={disabled} onClick={() => void download("pdf")}>
                  {busy === "pdf" ? "Preparing..." : "PDF only"}
                </Button>
                <Button type="button" variant="secondary" disabled={disabled} onClick={() => void download("json")}>
                  {busy === "json" ? "Preparing..." : "JSON only"}
                </Button>
              </div>
            </>
          )}
        </Card>
      )}

      {canAct && (
        <Card>
          <h2 className={headingClass}>Close the request</h2>
          <form
            className="mt-3 flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void act({ action: "close", status: result, outcome }, "Request closed.");
            }}
          >
            <fieldset className="border-0 m-0 p-0 flex flex-wrap gap-x-6">
              <legend className="sr-only">How it ended</legend>
              {(
                [
                  ["completed", "Done as asked"],
                  ["rejected", "Declined"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-2 min-h-[44px] text-[14px] cursor-pointer">
                  <input
                    type="radio"
                    name="dr-result"
                    checked={result === key}
                    onChange={() => setResult(key)}
                    className="w-[18px] h-[18px] accent-[#7720E9]"
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <div>
              <label htmlFor="dr-outcome" className="block text-[14px] font-medium mb-1.5">
                What was done, and what you told the parent
              </label>
              <textarea
                id="dr-outcome"
                required
                minLength={5}
                maxLength={2000}
                rows={3}
                value={outcome}
                onChange={(e) => setOutcome(e.target.value)}
                className={textareaClass}
              />
            </div>
            <div>
              <Button type="submit" disabled={disabled}>
                Close request
              </Button>
            </div>
          </form>
        </Card>
      )}

      {!isOpen && (
        <Card>
          <h2 className={headingClass}>How it ended</h2>
          <p className="mt-2 mb-0 text-[14px] leading-[22px] whitespace-pre-wrap break-words">{r.outcome}</p>
          <p className="mt-2 mb-0 text-[13px] text-[#777777]">
            {pill.label} on {r.completedAt && formatDateNairobi(r.completedAt)}
            {r.closedBy && ` by ${r.closedBy}`}
          </p>
          {r.canManage && (
            <Button
              type="button"
              variant="secondary"
              className="mt-4"
              disabled={disabled}
              onClick={() => void act({ action: "reopen" }, "Request reopened.")}
            >
              Reopen
            </Button>
          )}
        </Card>
      )}

      <Card>
        <h2 className={headingClass}>History</h2>
        <ul className="list-none m-0 mt-2 p-0 divide-y divide-[#E8E8ED]">
          {r.history.map((h) => (
            <li key={h.id} className="py-2.5 text-[14px] leading-[22px]">
              <span className="font-medium">{h.label}</span>
              {h.detail && <span className="break-words">: {h.detail}</span>}
              <div className="text-[12px] text-[#777777]">
                {formatDateTimeNairobi(h.at)} · {h.by}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
