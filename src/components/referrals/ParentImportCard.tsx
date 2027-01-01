"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Button, Card, Select } from "@/components/ui/primitives";
import { formatPhoneDisplay } from "@/lib/format";
import {
  PARENT_IMPORT_MAX_BYTES,
  type ParentColumns,
  type ParentImportPreview,
  type ParentImportResult,
} from "@/lib/parent-import";

const FIELDS: Array<{ key: keyof ParentColumns; label: string }> = [
  { key: "name", label: "Parent's name" },
  { key: "phone", label: "Phone number" },
  { key: "email", label: "Email (optional)" },
];
const SECOND_PARENT_FIELDS: typeof FIELDS = [
  { key: "name2", label: "Second parent's name" },
  { key: "phone2", label: "Second parent's phone" },
  { key: "email2", label: "Second parent's email" },
];

const parents = (n: number) => `${n} ${n === 1 ? "parent" : "parents"}`;

export function ParentImportCard({ onImported }: { onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ParentImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function send(chosen: File, columns: ParentColumns | null, commit: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      const form = new FormData();
      form.set("file", chosen);
      if (columns) form.set("columns", JSON.stringify(columns));
      if (commit) form.set("commit", "1");
      const res = await fetch("/api/referral-codes/import", { method: "POST", body: form });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        preview?: ParentImportPreview;
        result?: ParentImportResult;
      };
      if (!res.ok) {
        setMsg({ type: "err", text: data.error ?? "Could not read this file. Please try again." });
      } else if (data.preview) {
        setPreview(data.preview);
      } else if (data.result) {
        const r = data.result;
        setMsg({
          type: "ok",
          text:
            `Added ${parents(r.added)}.` +
            (r.codesGivenToExisting
              ? ` Gave a code to ${parents(r.codesGivenToExisting)} already in PREMIUM EDUCATIONAL INSTITUTION CRM.`
              : "") +
            (r.skipped ? ` Skipped ${r.skipped}.` : ""),
        });
        reset();
        onImported();
      }
    } catch {
      setMsg({ type: "err", text: "Could not reach PREMIUM EDUCATIONAL INSTITUTION CRM. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setPreview(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  function choose(next: File | null) {
    setPreview(null);
    setMsg(null);
    setFile(next);
    if (!next) return;
    if (next.size > PARENT_IMPORT_MAX_BYTES) {
      setMsg({ type: "err", text: "Files must be 2 MB or smaller." });
      return;
    }
    void send(next, null, false);
  }

  const cols = preview?.columns;
  const firstChosen = cols && cols.name !== null && cols.phone !== null;
  const secondChosen =
    cols &&
    (cols.name2 !== null
      ? cols.phone2 !== null
      : cols.phone2 === null && cols.email2 === null);
  const ready = preview && firstChosen && secondChosen;

  const columnPicker = ({ key, label }: (typeof FIELDS)[number]) =>
    file &&
    preview && (
      <div key={key}>
        <label htmlFor={`col-${key}`} className="block text-[14px] font-medium mb-1.5">
          {label}
        </label>
        <Select
          id={`col-${key}`}
          disabled={busy}
          value={preview.columns[key] ?? ""}
          onChange={(e) =>
            send(
              file,
              { ...preview.columns, [key]: e.target.value === "" ? null : Number(e.target.value) },
              false
            )
          }
        >
          <option value="">
            {key === "name" || key === "phone" ? "Choose a column" : "Not in this file"}
          </option>
          {preview.headings.map((heading, i) => (
            <option key={i} value={i}>
              {heading}
            </option>
          ))}
        </Select>
      </div>
    );
  const canImport = ready && preview.newParents + preview.alreadyInMecOne > 0;

  return (
    <Card>
      <h2 className="text-[17px] leading-[24px] font-semibold m-0">Import current parents</h2>
      <p className="text-[13px] leading-[20px] text-[#777777] mt-0.5 mb-3">
        Use an Excel (.xlsx) or CSV file with each parent's name, phone number and, if you have
        it, email. Father and mother can be in the same row. Leave out everything else. You see what will happen before anything is
        saved, and no message is sent.
      </p>
      <label htmlFor="parent-file" className="block text-[14px] font-medium mb-1.5">
        File
      </label>
      <input
        ref={inputRef}
        id="parent-file"
        type="file"
        accept=".xlsx,.csv"
        disabled={busy}
        onChange={(e) => choose(e.target.files?.[0] ?? null)}
        className="block w-full text-[14px] file:mr-3 file:min-h-[44px] file:px-4 file:rounded-[8px] file:border file:border-solid file:border-[#D2D2DA] file:bg-white file:text-[14px] file:font-medium file:cursor-pointer"
      />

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
      {busy && !preview && <p className="mt-3 mb-0 text-[13px] text-[#777777]">Checking the file...</p>}

      {file && preview && (
        <div className="mt-4 flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-3">
            {FIELDS.map(columnPicker)}
            {SECOND_PARENT_FIELDS.map(columnPicker)}
          </div>
          {preview.unusedColumns.length > 0 && (
            <p className="m-0 text-[13px] leading-[20px] text-[#2457C5]">
              Not used: {preview.unusedColumns.join(", ")}. If this is another parent, import this
              file first, then choose it again and pick those columns. Nobody is added twice.
            </p>
          )}

          {ready ? (
            <ul className="m-0 pl-5 text-[14px] leading-[24px] text-[#1D1D1F]">
              <li>{parents(preview.newParents)} will be added, each with a referral code</li>
              <li>{parents(preview.alreadyInMecOne)} already in PREMIUM EDUCATIONAL INSTITUTION CRM, matched by phone and name</li>
              <li>
                {preview.nameDiffersCount} not imported because the phone number has another name in
                PREMIUM EDUCATIONAL INSTITUTION CRM
              </li>
              <li>{preview.problemCount} skipped for other reasons</li>
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-[#2457C5]">
              {firstChosen
                ? "Choose both the name and phone columns for the second parent, or neither."
                : "Choose the name and phone columns."}
            </p>
          )}

          {preview.nameDiffersCount > 0 && (
            <div className="rounded-[8px] bg-[#EDF2FC] px-3.5 py-3 text-[13px] leading-[20px] text-[#1D1D1F]">
              <p className="m-0 font-medium">Same phone number, different name</p>
              <ul className="m-0 mt-1 pl-5 max-h-[260px] overflow-y-auto">
                {preview.nameDiffers.map((d, i) => (
                  <li key={i}>
                    Row {d.row}: {d.name} in your file,{" "}
                    <Link href={`/families/${d.familyId}`} target="_blank">
                      {d.recordName}
                    </Link>{" "}
                    in PREMIUM EDUCATIONAL INSTITUTION CRM
                  </li>
                ))}
                {preview.nameDiffersCount > preview.nameDiffers.length && (
                  <li>and {preview.nameDiffersCount - preview.nameDiffers.length} more</li>
                )}
              </ul>
              <p className="mt-1 mb-0">
                These get no code from this import. If it is the same person, open the record and
                create their code there.
              </p>
            </div>
          )}

          {preview.sample.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px] leading-[20px]">
                <caption className="text-left text-[#777777] pb-1">First new parents in the file</caption>
                <thead>
                  <tr className="border-b border-[#E8E8ED] text-[#777777] text-left">
                    <th scope="col" className="font-medium py-1.5 pr-3">Row</th>
                    <th scope="col" className="font-medium py-1.5 pr-3">Name</th>
                    <th scope="col" className="font-medium py-1.5 pr-3">Phone</th>
                    <th scope="col" className="font-medium py-1.5">Email</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((s) => (
                    <tr key={s.phone} className="border-b border-[#E8E8ED]">
                      <td className="py-1.5 pr-3">{s.row}</td>
                      <td className="py-1.5 pr-3">{s.name}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{formatPhoneDisplay(s.phone)}</td>
                      <td className="py-1.5">{s.email ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {preview.problemCount > 0 && (
            <details open={preview.problemCount <= 10}>
              <summary className="cursor-pointer text-[13px] font-medium">
                Skipped ({preview.problemCount})
              </summary>
              <ul className="m-0 mt-2 pl-5 text-[13px] leading-[20px] text-[#777777] max-h-[260px] overflow-y-auto">
                {preview.problems.map((p, i) => (
                  <li key={i}>
                    Row {p.row}
                    {p.name ? ` (${p.name})` : ""}: {p.reason}
                  </li>
                ))}
                {preview.problemCount > preview.problems.length && (
                  <li>and {preview.problemCount - preview.problems.length} more</li>
                )}
              </ul>
              <p className="mt-2 mb-0 text-[13px] text-[#777777]">
                You can fix these and import the file again. Nobody is added twice.
              </p>
            </details>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy || !canImport}
              onClick={() => send(file, preview.columns, true)}
            >
              {busy ? "Working..." : "Import"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
