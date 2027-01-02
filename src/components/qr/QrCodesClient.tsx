"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { Button, Card, Input, StatusPill } from "@/components/ui/primitives";
import { formatDateNairobi } from "@/lib/format";
import type { QrPlacement } from "@/server/services/qr-placement-service";
import { CopyLinkButton } from "./CopyLinkButton";

export function QrCodesClient({
  initialPlacements,
  testAddress,
}: {
  initialPlacements: QrPlacement[];
  /** Set when this copy of PREMIUM EDUCATIONAL INSTITUTION CRM is not the school's final address. */
  testAddress: string | null;
}) {
  const [placements, setPlacements] = useState(initialPlacements);
  const [name, setName] = useState("");
  const [campaign, setCampaign] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  async function send(url: string, method: "POST" | "PATCH", body: unknown, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMsg({ type: "err", text: data.error ?? "Could not save. Please try again." });
        return false;
      }
      setMsg({ type: "ok", text: okText });
      const list = await fetch("/api/qr-placements");
      if (list.ok) setPlacements((await list.json()).placements);
      return true;
    } catch {
      setMsg({ type: "err", text: "Could not reach PREMIUM EDUCATIONAL INSTITUTION CRM. Check your connection and try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const ok = await send(
      "/api/qr-placements",
      "POST",
      { name, campaign },
      `Created a QR code for ${name.trim()}.`
    );
    if (ok) {
      setName("");
      setCampaign("");
    }
  }

  const active = placements.filter((p) => p.isActive);
  const retired = placements.filter((p) => !p.isActive);

  function renderPlacement(p: QrPlacement) {
    return (
      <li key={p.id}>
        <Card className="h-full flex flex-col sm:flex-row gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/qr-placements/${p.id}/image?format=svg`}
            alt={`QR code for ${p.name}`}
            width={132}
            height={132}
            className="w-[132px] h-[132px] shrink-0 border border-[#E8E8ED] rounded-[8px]"
          />
          <div className="min-w-0 flex-1 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="m-0 text-[14px] leading-[22px] font-semibold text-[#1D1D1F]">{p.name}</h3>
              {!p.isActive && <StatusPill tone="on_track" label="Retired" showIcon={false} />}
            </div>
            <div className="text-[12px] leading-[18px] text-[#777777]">
              {p.campaign ? `Campaign: ${p.campaign} · ` : ""}Created {formatDateNairobi(p.createdAt)}
            </div>
            {p.enquiries !== null && (
              <div className="text-[13px] leading-[20px] text-[#1D1D1F]">
                {p.enquiries} {p.enquiries === 1 ? "enquiry" : "enquiries"} · {p.enrolled} enrolled
              </div>
            )}
            <div className="text-[13px] leading-[20px] text-[#1D1D1F] break-all select-all">{p.link}</div>
            <div className="mt-auto pt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
              <CopyLinkButton link={p.link} label={`Copy link for ${p.name}`} />
              {(["png", "svg"] as const).map((format) => (
                <a
                  key={format}
                  href={`/api/qr-placements/${p.id}/image?format=${format}&download=1`}
                  download
                  aria-label={`Download ${format.toUpperCase()} for ${p.name}`}
                  className="inline-flex items-center gap-1.5 min-h-[32px] text-[13px] font-medium text-[#2457C5] hover:text-[#2457C5] no-underline"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {format.toUpperCase()}
                </a>
              ))}
              <button
                type="button"
                disabled={busy}
                aria-label={`${p.isActive ? "Retire" : "Restore"} ${p.name}`}
                onClick={() =>
                  send(
                    `/api/qr-placements/${p.id}`,
                    "PATCH",
                    { isActive: !p.isActive },
                    p.isActive
                      ? `Retired ${p.name}. Printed copies still open the form and are still counted.`
                      : `Restored ${p.name}.`
                  )
                }
                className="min-h-[32px] text-[13px] font-medium text-[#777777] hover:text-[#1D1D1F] bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50"
              >
                {p.isActive ? "Retire" : "Restore"}
              </button>
            </div>
          </div>
        </Card>
      </li>
    );
  }

  return (
    <div className="flex flex-col gap-5 max-w-[1180px]">
      <div>
        <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">QR codes</h1>
        <p className="text-[13px] leading-[20px] text-[#777777] mt-1 mb-0">
          Make one code for each banner, flyer or matatu. Enquiries from it are counted under its
          name on the <Link href="/dashboard">Dashboard</Link>.
        </p>
      </div>

      {testAddress && (
        <div className="px-3.5 py-2.5 rounded-[8px] text-[13px] leading-[20px] bg-[#EDF2FC] text-[#2457C5]">
          <strong>For testing only, do not print these.</strong> Codes made here open {testAddress},
          which is not the school&rsquo;s final address.
        </div>
      )}

      <Card>
        <h2 className="text-[17px] leading-[24px] font-semibold m-0">New QR code</h2>
        <form onSubmit={handleCreate} className="mt-3 flex flex-col md:flex-row md:items-end gap-3">
          <div className="flex-[2]">
            <label htmlFor="qr-name" className="block text-[14px] font-medium mb-1.5">
              Where will it be?
            </label>
            <Input
              id="qr-name"
              required
              minLength={3}
              maxLength={120}
              placeholder="Banner, Ngong Road, Jan 2027"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex-1">
            <label htmlFor="qr-campaign" className="block text-[14px] font-medium mb-1.5">
              Campaign <span className="font-normal text-[#777777]">optional</span>
            </label>
            <Input
              id="qr-campaign"
              maxLength={120}
              placeholder="Term 2 intake"
              value={campaign}
              onChange={(e) => setCampaign(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy} className="!min-h-[48px]">
            Create QR code
          </Button>
        </form>
        {msg && (
          <div
            role={msg.type === "err" ? "alert" : "status"}
            className={`mt-3 px-3.5 py-2.5 rounded-[8px] text-[13px] ${
              msg.type === "ok" ? "bg-[#E6F4EC] text-[#17613F]" : "bg-[#FDECEA] text-[#C4251D]"
            }`}
          >
            {msg.text}
          </div>
        )}
      </Card>

      {active.length === 0 ? (
        <p className="text-[13px] text-[#777777] m-0">No QR codes in use. Create the first one above.</p>
      ) : (
        <ul className="list-none m-0 p-0 grid gap-4 lg:grid-cols-2">{active.map(renderPlacement)}</ul>
      )}

      {retired.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[14px] font-medium text-[#1D1D1F]">
            Retired ({retired.length})
          </summary>
          <ul className="list-none m-0 mt-3 p-0 grid gap-4 lg:grid-cols-2">{retired.map(renderPlacement)}</ul>
        </details>
      )}
    </div>
  );
}
