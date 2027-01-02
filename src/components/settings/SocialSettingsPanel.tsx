"use client";

import { useEffect, useState } from "react";
import { Button, Card, Input, Skeleton, StatusPill } from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  type ConnectablePlatform,
  REVIEW_SCORE,
  SCHOOL_PAGES,
  SOCIAL_PLATFORM_LABELS,
  type SocialRules,
} from "@/lib/social";
import type { SocialConnectionView } from "@/server/services/social-connection-service";

interface SocialSettings {
  connections: SocialConnectionView[];
  rules: SocialRules;
}

type FieldKey = "accountId" | "token" | "refreshToken" | "clientId" | "clientSecret";

interface FieldDef {
  key: FieldKey;
  label: string;
  secret?: boolean;
  optional?: boolean;
}

const PAGE_FIELDS: Record<ConnectablePlatform, { reads: string; help: string; fields: FieldDef[] }> = {
  facebook: {
    reads: "Comments, Messenger messages and lead forms",
    help: "Needs a Meta developer app owned by the school's business portfolio, and a Page access token that does not expire. Permissions: pages_show_list, pages_read_engagement, pages_read_user_content, pages_messaging, leads_retrieval and pages_manage_metadata.",
    fields: [
      { key: "accountId", label: "Page ID" },
      { key: "token", label: "Page access token", secret: true },
    ],
  },
  instagram: {
    reads: "Comments and direct messages",
    help: "The account must be a professional account linked to the Facebook Page. Connect Facebook first. The same token is used, with instagram_basic, instagram_manage_comments and instagram_manage_messages added.",
    fields: [
      { key: "accountId", label: "Instagram account ID" },
      { key: "token", label: "Access token (leave empty to use Facebook's)", secret: true, optional: true },
    ],
  },
  tiktok: {
    reads: "Comments on your videos. TikTok does not share private messages",
    help: "Needs a TikTok Business account and an approved TikTok API for Business app. The access token lasts one day, so add the other three to have it renewed.",
    fields: [
      { key: "accountId", label: "Business ID (open_id)" },
      { key: "token", label: "Access token", secret: true },
      { key: "refreshToken", label: "Refresh token", secret: true, optional: true },
      { key: "clientId", label: "App ID", optional: true },
      { key: "clientSecret", label: "App secret", secret: true, optional: true },
    ],
  },
  youtube: {
    reads: "Comments on your videos",
    help: "The simplest to connect. In Google Cloud, switch on YouTube Data API v3 and create an API key limited to it. The channel ID is in YouTube Studio, under Settings, Channel, Advanced settings.",
    fields: [
      { key: "accountId", label: "Channel ID (starts with UC)" },
      { key: "token", label: "API key", secret: true },
    ],
  },
};

async function save(body: unknown): Promise<{ settings?: SocialSettings; error?: string }> {
  try {
    const res = await fetch("/api/settings/social", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return res.ok ? { settings: data } : { error: data.error ?? "Could not save." };
  } catch {
    return { error: "Could not reach the server. Try again." };
  }
}

export function SocialSettingsPanel() {
  const [settings, setSettings] = useState<SocialSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/settings/social", { cache: "no-store" });
        const data = await res.json();
        if (res.ok) setSettings(data);
        else setError(data.error ?? "Could not load the social media settings.");
      } catch {
        setError("Could not reach the server. Try again.");
      }
    })();
  }, []);

  if (error) {
    return (
      <p role="alert" className="text-[14px] text-[#C4251D]">
        {error}
      </p>
    );
  }
  if (!settings) return <Skeleton className="h-[240px] w-full" />;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <h2 className="m-0 text-[18px] font-semibold text-[#1D1D1F]">Social media pages</h2>
        <p className="mb-0 mt-1 max-w-[720px] text-[14px] leading-[22px] text-[#777777]">
          Comments and messages from connected pages are checked for admissions leads. Clear leads
          go into the pipeline at New. Nothing is ever posted or sent from here. LinkedIn does not
          share comments, so add those by hand in the Social feed.
        </p>
      </Card>
      <RulesCard rules={settings.rules} onSaved={setSettings} />
      {settings.connections.map((c) => (
        <PageCard
          key={c.platform}
          connection={c}
          onSaved={setSettings}
        />
      ))}
    </div>
  );
}

function RulesCard({
  rules,
  onSaved,
}: {
  rules: SocialRules;
  onSaved: (s: SocialSettings) => void;
}) {
  const [autoAdd, setAutoAdd] = useState(rules.autoAdd);
  const [leadScore, setLeadScore] = useState(String(rules.leadScore));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { settings, error } = await save({
      action: "rules",
      autoAdd,
      leadScore: Number(leadScore),
    });
    setBusy(false);
    setMessage(settings ? { ok: true, text: "Saved." } : { ok: false, text: error! });
    if (settings) onSaved(settings);
  }

  return (
    <Card>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <h3 className="m-0 text-[16px] font-semibold text-[#1D1D1F]">What counts as a lead</h3>
        <label className="flex min-h-[44px] items-center gap-3 text-[14px] text-[#1D1D1F]">
          <input
            type="checkbox"
            checked={autoAdd}
            onChange={(e) => setAutoAdd(e.target.checked)}
            className="h-5 w-5 accent-[#2457C5]"
          />
          Add clear leads to the pipeline automatically
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
          Score that makes a clear lead
          <Input
            type="number"
            required
            min={REVIEW_SCORE + 1}
            max={100}
            value={leadScore}
            onChange={(e) => setLeadScore(e.target.value)}
            className="max-w-[120px]"
          />
        </label>
        <p className="m-0 text-[13px] text-[#777777]">
          Below this score and down to {REVIEW_SCORE}, items wait under To review. Lower ones go to
          Not leads, where the text is deleted after 30 days.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" disabled={busy}>
            {busy ? "Saving..." : "Save"}
          </Button>
          {message && (
            <span
              role={message.ok ? "status" : "alert"}
              className={`text-[13px] ${message.ok ? "text-[#17613F]" : "text-[#C4251D]"}`}
            >
              {message.text}
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

function PageCard({
  connection: c,
  onSaved,
}: {
  connection: SocialConnectionView;
  onSaved: (s: SocialSettings) => void;
}) {
  const { reads, help, fields } = PAGE_FIELDS[c.platform];
  const label = SOCIAL_PLATFORM_LABELS[c.platform];
  const [values, setValues] = useState<Partial<Record<FieldKey, string>>>({
    accountId: c.accountId ?? "",
    clientId: c.clientId ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSaved: Partial<Record<FieldKey, boolean>> = {
    token: c.hasToken,
    refreshToken: c.hasRefreshToken,
    clientSecret: c.hasClientSecret,
  };

  async function run(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const { settings, error: failed } = await save({ platform: c.platform, ...body });
    setBusy(false);
    if (settings) {
      setValues((v) => ({ accountId: v.accountId, clientId: v.clientId }));
      onSaved(settings);
    } else {
      setError(failed ?? "Could not save.");
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="m-0 text-[16px] font-semibold text-[#1D1D1F]">{label}</h3>
          <p className="m-0 mt-0.5 text-[13px] leading-[20px] text-[#777777]">
            {reads}.{" "}
            <a href={SCHOOL_PAGES[c.platform]} target="_blank" rel="noopener noreferrer">
              See the school&apos;s page
            </a>
          </p>
        </div>
        <StatusPill
          tone={c.enabled ? (c.lastError ? "overdue" : "done") : "on_track"}
          showIcon={c.enabled}
          label={c.enabled ? `Connected to ${c.pageName}` : "Not connected"}
        />
      </div>

      {c.enabled && (
        <p className="mb-0 mt-2 text-[13px] text-[#777777]">
          {c.lastSuccessAt ? `Last read ${formatDateTimeNairobi(c.lastSuccessAt)}.` : "Not read yet."}
        </p>
      )}
      {c.enabled && c.lastError && (
        <p className="mb-0 mt-1 text-[13px] text-[#C4251D]">{c.lastError}</p>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run({ action: "connect", ...values });
        }}
        className="mt-4 flex flex-col gap-3"
      >
        <p className="m-0 max-w-[760px] text-[13px] leading-[20px] text-[#777777]">{help}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <label key={f.key} className="flex flex-col gap-1 text-[13px] font-medium text-[#1D1D1F]">
              {f.label}
              <Input
                type={f.secret ? "password" : "text"}
                autoComplete={f.secret ? "new-password" : "off"}
                required={!f.optional && !isSaved[f.key]}
                placeholder={isSaved[f.key] ? "Saved. Leave empty to keep it" : undefined}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        {error && (
          <p role="alert" className="m-0 text-[13px] text-[#C4251D]">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? "Checking..." : c.enabled ? "Save and check again" : "Connect"}
          </Button>
          {(c.enabled || c.hasToken) && (
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => run({ action: "disconnect" })}
            >
              Disconnect
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
