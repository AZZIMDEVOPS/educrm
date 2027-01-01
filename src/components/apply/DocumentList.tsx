"use client";

import React, { useState } from "react";
import type { ApplicationFormDocument } from "@/server/services/application-form-service";

const MAX_BYTES = 10 * 1024 * 1024;

const NEED_TEXT = {
  now: "Needed for this application",
  before_offer: "Can wait. We need it before offering a place",
  optional: "Optional",
} as const;

/** The documents a form asks for. Files can be added or replaced, but never opened from here. */
export function DocumentList({
  documents,
  endpoint,
  onChange,
}: {
  documents: ApplicationFormDocument[];
  endpoint: string;
  onChange: (documents: ApplicationFormDocument[]) => void;
}) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  const upload = async (doc: ApplicationFormDocument, file: File) => {
    if (file.size > MAX_BYTES) {
      setError({ id: doc.documentTypeId, text: "This file is larger than 10 MB. Choose a smaller one." });
      return;
    }
    setBusyId(doc.documentTypeId);
    setError(null);
    try {
      const body = new FormData();
      body.set("documentTypeId", doc.documentTypeId);
      body.set("file", file);
      const res = await fetch(endpoint, { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as {
        documents?: ApplicationFormDocument[];
        error?: string;
      };
      if (!res.ok || !data.documents) {
        setError({
          id: doc.documentTypeId,
          text: data.error ?? "The file could not be added. Please try again.",
        });
        return;
      }
      onChange(data.documents);
    } catch {
      setError({
        id: doc.documentTypeId,
        text: "The file could not be added. Check your internet connection and try again.",
      });
    } finally {
      setBusyId("");
    }
  };

  return (
    <ul className="docs">
      {documents.map((doc) => {
        const id = doc.documentTypeId;
        const problem = error?.id === id ? error.text : "";
        return (
          <li key={id}>
            <div>
              <b>{doc.name}</b>
              {doc.filename ? (
                <p className="doc-state">
                  {doc.filename}
                  {doc.status === "verified" && ". Checked by the school"}
                  {doc.status === "pending" && ". Added"}
                </p>
              ) : (
                <p className="hint">{NEED_TEXT[doc.need]}</p>
              )}
              {doc.status === "rejected" && (
                <p className="err">
                  Please add it again{doc.rejectionReason ? `: ${doc.rejectionReason}` : "."}
                </p>
              )}
              <p className="err" role="alert" hidden={!problem}>
                {problem}
              </p>
            </div>
            {doc.status !== "verified" && (
              <label className="btn quiet file">
                {busyId === id ? "Adding..." : doc.filename ? "Replace" : "Add file"}
                <span className="sr"> {doc.name}</span>
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  disabled={Boolean(busyId)}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void upload(doc, file);
                  }}
                />
              </label>
            )}
          </li>
        );
      })}
    </ul>
  );
}
