"use client";

import React, { useState } from "react";
import { Download, Eye, Upload } from "lucide-react";
import { Button, Input, StatusPill } from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";

export interface DocumentItemView {
  id: string;
  documentTypeId: string;
  name: string;
  status: string;
  isExempt?: boolean;
  rejectionReason: string | null;
  version: number;
  hasFile: boolean;
  originalFilename: string | null;
  sizeBytes: number | null;
  uploadedAt?: string | null;
  uploadedByName?: string | null;
  previousVersions: Array<{
    id: string;
    version: number;
    originalFilename: string | null;
    status: string;
    uploadedAt: string;
    uploadedByName: string;
  }>;
}

function docStatusPill(
  status: string,
  isExempt?: boolean,
  originalFilename?: string | null
): {
  tone: "done" | "due_soon" | "overdue" | "on_track";
  label: string;
} {
  if (
    status === "pending" &&
    originalFilename &&
    originalFilename.startsWith("MEC-Offer-Letter-")
  ) {
    return { tone: "due_soon", label: "Draft, awaiting approval" };
  }
  switch (status) {
    case "verified":
      return { tone: "done", label: "Verified" };
    case "pending":
      return { tone: "due_soon", label: "To check" };
    case "rejected":
      return { tone: "overdue", label: "Rejected" };
    default:
      return isExempt
        ? { tone: "on_track", label: "Not needed" }
        : { tone: "overdue", label: "Missing" };
  }
}

export function ChildDocumentsSection({
  familyId,
  applicationId,
  documents,
  canUpload,
  canView,
  canReview,
  onUpdated,
}: {
  familyId: string;
  applicationId: string;
  documents: DocumentItemView[];
  canUpload: boolean;
  canView: boolean;
  canReview: boolean;
  onUpdated: () => Promise<void>;
}) {
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [rejectDocId, setRejectDocId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");

  const handleFileSelected = async (documentTypeId: string, docId: string, file: File | null) => {
    if (!file) return;
    setError("");
    if (file.size > 10 * 1024 * 1024) {
      setError("Files must be 10 MB or smaller.");
      return;
    }

    setBusyDocId(docId);
    try {
      const fd = new FormData();
      fd.append("applicationId", applicationId);
      fd.append("documentTypeId", documentTypeId);
      fd.append("file", file);

      const res = await fetch(`/api/families/${familyId}/documents`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not upload document.");
        return;
      }
      await onUpdated();
    } catch {
      setError("Network error while uploading document.");
    } finally {
      setBusyDocId(null);
    }
  };

  const handleReview = async (docId: string, decision: "verified" | "rejected") => {
    setError("");
    if (decision === "rejected" && !rejectReason.trim()) {
      setError("Enter a reason when rejecting a document.");
      return;
    }
    setBusyDocId(docId);
    try {
      const res = await fetch(`/api/documents/${docId}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          rejectionReason: decision === "rejected" ? rejectReason.trim() : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not update document status.");
        return;
      }
      setRejectDocId(null);
      setRejectReason("");
      await onUpdated();
    } catch {
      setError("Network error while updating document.");
    } finally {
      setBusyDocId(null);
    }
  };

  if (documents.length === 0) return null;

  return (
    <div className="mt-4 pt-3 border-t border-[#E8E8ED]">
      <div className="text-[12px] font-semibold uppercase tracking-wide text-[#777777] mb-1">
        Documents
      </div>
      {error && (
        <div className="mb-2 rounded-[6px] border border-[#C4251D] bg-[#FDECEA] px-2.5 py-1.5 text-[12px] text-[#C4251D]">
          {error}
        </div>
      )}
      <div className="flex flex-col divide-y divide-[#E8E8ED]">
        {documents.map((doc) => {
          const pill = docStatusPill(doc.status, doc.isExempt, doc.originalFilename);
          const isBusy = busyDocId === doc.id;
          return (
            <div key={doc.id} className="py-2.5 flex flex-col gap-1.5 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[#1D1D1F]">
                  {doc.name}
                  {doc.hasFile && doc.version > 1 && (
                    <span className="ml-1 text-[11px] font-normal text-[#777777]">
                      (v{doc.version})
                    </span>
                  )}
                </span>
                <StatusPill tone={pill.tone} label={pill.label} showIcon={false} />
              </div>

              {doc.rejectionReason && (
                <div className="text-[12px] text-[#C4251D]">
                  Rejected: {doc.rejectionReason}
                </div>
              )}

              {canView && doc.originalFilename && (
                <div className="text-[12px] text-[#777777] truncate">
                  {doc.originalFilename}
                  {doc.sizeBytes ? ` (${Math.max(1, Math.round(doc.sizeBytes / 1024))} KB)` : ""}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 mt-0.5">
                {canUpload && (
                  <label className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2457C5] hover:text-[#2457C5] cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {isBusy ? "Uploading..." : doc.hasFile ? "Replace" : "Upload"}
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                      className="sr-only"
                      disabled={isBusy}
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        e.target.value = "";
                        void handleFileSelected(doc.documentTypeId, doc.id, f);
                      }}
                    />
                  </label>
                )}

                {canView && doc.hasFile && (
                  <>
                    <a
                      href={`/api/documents/${doc.id}/file`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2457C5] hover:text-[#2457C5]"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      View
                    </a>
                    <a
                      href={`/api/documents/${doc.id}/file?download=1`}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2457C5] hover:text-[#2457C5]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </a>
                  </>
                )}

                {canReview && doc.hasFile && doc.status !== "verified" && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleReview(doc.id, "verified")}
                    className="text-[12px] font-medium text-[#17613F] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Verify
                  </button>
                )}

                {canReview && doc.hasFile && doc.status !== "rejected" && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setRejectDocId(rejectDocId === doc.id ? null : doc.id);
                      setRejectReason("");
                    }}
                    className="text-[12px] font-medium text-[#C4251D] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Reject
                  </button>
                )}
              </div>

              {rejectDocId === doc.id && (
                <div className="mt-1.5 flex flex-col gap-2 rounded-[8px] bg-[#F5F5F7] p-2.5">
                  <label htmlFor={`reject-${doc.id}`} className="text-[12px] font-medium text-[#1D1D1F]">
                    Reason for rejection (the family sees it on their application form)
                  </label>
                  <Input
                    id={`reject-${doc.id}`}
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="e.g. Photo is blurry, please upload a clearer copy"
                  />
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleReview(doc.id, "rejected")}
                    >
                      Confirm reject
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setRejectDocId(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {canView && doc.previousVersions.length > 0 && (
                <div className="mt-1">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedHistory((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                    }
                    className="text-[11px] text-[#777777] hover:text-[#2457C5] underline bg-transparent border-0 p-0 cursor-pointer"
                  >
                    {expandedHistory[doc.id]
                      ? "Hide previous versions"
                      : `Previous versions (${doc.previousVersions.length})`}
                  </button>
                  {expandedHistory[doc.id] && (
                    <div className="mt-1.5 pl-2 border-l-2 border-[#E8E8ED] flex flex-col gap-1.5">
                      {doc.previousVersions.map((pv) => (
                        <div key={pv.id} className="text-[11px] text-[#777777] flex flex-wrap items-center gap-2">
                          <span>
                            v{pv.version} · {pv.originalFilename ?? "File"} · Uploaded{" "}
                            {formatDateTimeNairobi(pv.uploadedAt)} by {pv.uploadedByName}
                          </span>
                          <a
                            href={`/api/documents/${pv.id}/file`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#2457C5] underline"
                          >
                            View
                          </a>
                          <a
                            href={`/api/documents/${pv.id}/file?download=1`}
                            className="text-[#2457C5] underline"
                          >
                            Download
                          </a>
                          {canReview && (
                            <button
                              type="button"
                              disabled={busyDocId === pv.id}
                              onClick={async () => {
                                setBusyDocId(pv.id);
                                setError("");
                                try {
                                  const res = await fetch(`/api/documents/${pv.id}/set-current`, {
                                    method: "PATCH",
                                  });
                                  const d = await res.json().catch(() => ({}));
                                  if (!res.ok) {
                                    setError(d.error ?? "Could not set current document.");
                                  } else {
                                    await onUpdated();
                                  }
                                } finally {
                                  setBusyDocId(null);
                                }
                              }}
                              className="text-[#17613F] underline bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50 disabled:cursor-wait text-[11px]"
                            >
                              {busyDocId === pv.id ? "Setting..." : "Set as current"}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
