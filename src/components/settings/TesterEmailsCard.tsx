"use client";

import React, { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Card, Input } from "@/components/ui/primitives";

export function TesterEmailsCard<T>({
  testers,
  serverAddresses,
  sendingAllowed,
  onChanged,
}: {
  testers: string[];
  /** Set in the server's own settings, so they can't be removed here. */
  serverAddresses: string[];
  sendingAllowed: boolean;
  onChanged: (connection: T) => void;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(method: "POST" | "DELETE", address: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/mailbox/testers", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not change the tester emails.");
        return;
      }
      if (method === "POST") setEmail("");
      onChanged(data.connection);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h3 className="text-[16px] font-semibold m-0 mb-1">2. Tester emails</h3>
      <p className="text-[13px] text-[#777777] mt-0 mb-3 max-w-[680px]">
        While PREMIUM EDUCATIONAL INSTITUTION CRM is being tested, only these addresses get real email. Everyone else&apos;s
        goes to the test outbox. Email from these addresses to the mailbox is brought in, unless
        the address belongs to a staff account. Add only people who have agreed to test.
      </p>

      {!sendingAllowed && (
        <p className="text-[13px] text-[#2457C5] bg-[#EDF2FC] border border-[#C7D7F5] rounded-[8px] px-3 py-2 mt-0 mb-3 max-w-[680px]">
          Real sending is switched off on the server, so these addresses get nothing yet. You can
          still prepare the list.
        </p>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          change("POST", email);
        }}
        className="flex flex-wrap items-end gap-3 max-w-[520px]"
      >
        <div className="flex-1 min-w-[220px]">
          <label htmlFor="tester-email" className="block text-[13px] font-medium mb-1">
            Email address
          </label>
          <Input
            id="tester-email"
            type="email"
            required
            autoComplete="off"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <Button type="submit" variant="secondary" disabled={busy}>
          <Plus className="w-4 h-4" />
          Add tester
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-[13px] text-[#C4251D] mt-2 mb-0">
          {error}
        </p>
      )}

      {testers.length + serverAddresses.length === 0 ? (
        <p className="text-[13px] text-[#777777] mt-3 mb-0">No testers yet.</p>
      ) : (
        <ul className="list-none p-0 mt-3 mb-0 max-w-[520px] border border-[#E8E8ED] rounded-[8px] divide-y divide-[#E8E8ED]">
          {testers.map((address) => (
            <li key={address} className="flex items-center justify-between gap-3 pl-3.5 pr-1.5 py-0.5">
              <span className="text-[14px] break-all">{address}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => change("DELETE", address)}
                aria-label={`Remove ${address}`}
                className="shrink-0 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-[8px] border-0 bg-transparent text-[#C4251D] cursor-pointer hover:bg-[#FDECEA] disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
          {serverAddresses.map((address) => (
            <li key={`server-${address}`} className="px-3.5 py-2.5 text-[14px]">
              <span className="break-all">{address}</span>
              <span className="block text-[12px] text-[#777777]">
                Set on the server, so it can&apos;t be removed here
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
