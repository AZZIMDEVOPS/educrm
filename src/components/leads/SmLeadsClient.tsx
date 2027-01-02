"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRightCircle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  ExternalLink,
  History,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  FieldLabel,
  Input,
  MetricCard,
  NotificationBanner,
  PageHeader,
  Select,
  StatusPill,
} from "@/components/ui/primitives";
import { formatDateTimeNairobi } from "@/lib/format";
import {
  SM_LEAD_STATUSES,
  SM_PLATFORM_LABELS,
  SM_PLATFORMS,
  type SmLeadStatus,
  type SmLeadView,
  type SmLeadsSummary,
  type SmPlatform,
} from "@/lib/leads-constants";

interface SmLeadsDashboardPayload {
  summary: SmLeadsSummary;
  leads: SmLeadView[];
  canManage: boolean;
  connectedAccounts: Array<{
    platform: string;
    name: string;
    handle: string;
    url: string;
    connected: boolean;
    lastSuccessAt: string | null;
  }>;
  meta: {
    grades: Array<{ id: string; name: string; sectionName: string }>;
    intakes: Array<{
      id: string;
      name: string;
      curriculum: string;
      year: number;
      term: number;
      isDefault: boolean;
    }>;
    staff: Array<{ id: string; name: string; role: string }>;
  };
}

function statusPillTone(status: SmLeadStatus) {
  if (status === "Transferred" || status === "Qualified") return "done" as const;
  if (status === "Duplicate" || status === "Rejected") return "overdue" as const;
  if (status === "Under Review") return "due_soon" as const;
  return "purple" as const;
}

export function SmLeadsClient({
  initialData,
}: {
  initialData: SmLeadsDashboardPayload;
}) {
  const [data, setData] = useState<SmLeadsDashboardPayload>(initialData);
  const [q, setQ] = useState("");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [assignedFilter, setAssignedFilter] = useState<string>("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Capture Lead Modal
  const [captureOpen, setCaptureOpen] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [igConfig, setIgConfig] = useState<{
    bioCaptureUrl: string;
    webhookCallbackUrl: string;
    webhookSecretConfigured: boolean;
    canConfigure: boolean;
    instagram: { enabled: boolean; pageName: string | null; accountId: string | null; lastSuccessAt: string | null; lastError: string | null } | null;
    facebook: { enabled: boolean; pageName: string | null; accountId: string | null } | null;
  } | null>(null);
  const [igToken, setIgToken] = useState("");
  const [igAccountId, setIgAccountId] = useState("");
  const [igFbPageId, setIgFbPageId] = useState("");
  const [igDiscovered, setIgDiscovered] = useState<
    Array<{
      facebookPageId: string;
      facebookPageName: string;
      instagramAccountId: string;
      instagramUsername: string;
    }>
  >([]);
  const [igBusy, setIgBusy] = useState(false);
  const [copiedBio, setCopiedBio] = useState(false);
  const [liConfig, setLiConfig] = useState<{
    linkedinUrl: string;
    adminDashboardUrl: string;
    defaultOrganizationId: string;
    ctaCaptureUrl: string;
    webhookCallbackUrl: string;
    signingSecretConfigured: boolean;
    canConfigure: boolean;
    linkedin: {
      enabled: boolean;
      pageName: string | null;
      organizationId: string | null;
      hasToken: boolean;
      hasClientSecret: boolean;
      lastSuccessAt: string | null;
      lastError: string | null;
    } | null;
  } | null>(null);
  const [liToken, setLiToken] = useState("");
  const [liOrgId, setLiOrgId] = useState("34716974");
  const [liClientSecret, setLiClientSecret] = useState("");
  const [liDiscovered, setLiDiscovered] = useState<
    Array<{
      organizationId: string;
      organizationUrn: string;
      name: string;
      vanityName: string | null;
    }>
  >([]);
  const [liBusy, setLiBusy] = useState(false);
  const [copiedLiCta, setCopiedLiCta] = useState(false);
  const [copiedLiWebhook, setCopiedLiWebhook] = useState(false);
  const [ttConfig, setTtConfig] = useState<{
    tiktokHandle: string;
    tiktokUrl: string;
    adsManagerUrl: string;
    businessCenterUrl: string;
    bioCaptureUrl: string;
    webhookCallbackUrl: string;
    signingSecretConfigured: boolean;
    canConfigure: boolean;
    tiktok: {
      enabled: boolean;
      pageName: string | null;
      advertiserId: string | null;
      appId: string | null;
      hasToken: boolean;
      hasAppSecret: boolean;
      lastSuccessAt: string | null;
      lastError: string | null;
    } | null;
  } | null>(null);
  const [ttToken, setTtToken] = useState("");
  const [ttAdvertiserId, setTtAdvertiserId] = useState("");
  const [ttAppId, setTtAppId] = useState("");
  const [ttAppSecret, setTtAppSecret] = useState("");
  const [ttDiscovered, setTtDiscovered] = useState<
    Array<{ advertiserId: string; advertiserName: string }>
  >([]);
  const [ttBusy, setTtBusy] = useState(false);
  const [copiedTtBio, setCopiedTtBio] = useState(false);
  const [copiedTtWebhook, setCopiedTtWebhook] = useState(false);
  const [capPlatform, setCapPlatform] = useState<SmPlatform>("instagram");
  const [capCampaign, setCapCampaign] = useState("@moieducentre");
  const [capName, setCapName] = useState("");
  const [capPhone, setCapPhone] = useState("");
  const [capEmail, setCapEmail] = useState("");
  const [capClass, setCapClass] = useState("");
  const [capMessage, setCapMessage] = useState("");

  // Selected lead for Review & Transfer drawer
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null);
  const activeLead = useMemo(
    () => data.leads.find((l) => l.id === activeLeadId) ?? null,
    [data.leads, activeLeadId]
  );

  // Review editor state
  const [revName, setRevName] = useState("");
  const [revPhone, setRevPhone] = useState("");
  const [revEmail, setRevEmail] = useState("");
  const [revClass, setRevClass] = useState("");
  const [revGradeId, setRevGradeId] = useState("");
  const [revIntakeId, setRevIntakeId] = useState("");
  const [revAssignedTo, setRevAssignedTo] = useState("");
  const [revStatus, setRevStatus] = useState<SmLeadStatus>("Under Review");
  const [revNotes, setRevNotes] = useState("");

  // Transfer options
  const [transferMenuOpen, setTransferMenuOpen] = useState(false);
  const [transferChildName, setTransferChildName] = useState("");

  function openReview(lead: SmLeadView) {
    setActiveLeadId(lead.id);
    setRevName(lead.fullName);
    setRevPhone(lead.phone ?? "");
    setRevEmail(lead.email ?? "");
    setRevClass(lead.interestedClass ?? "");
    setRevGradeId(lead.gradeId ?? "");
    setRevIntakeId(lead.intakeId ?? "");
    setRevAssignedTo(lead.assignedTo ?? "");
    setRevStatus(lead.status);
    setRevNotes(lead.reviewNotes);
    setTransferChildName("");
    setTransferMenuOpen(false);
    setError(null);
  }

  async function refreshDashboard() {
    const res = await fetch("/api/sm-leads", { cache: "no-store" });
    if (res.ok) {
      const next: SmLeadsDashboardPayload = await res.json();
      setData(next);
    }
  }

  async function loadIgConfig() {
    const res = await fetch("/api/sm-leads/instagram-connect", { cache: "no-store" });
    if (res.ok) {
      const cfg = await res.json();
      setIgConfig(cfg);
      if (cfg.instagram?.accountId && !igAccountId) setIgAccountId(cfg.instagram.accountId);
      if (cfg.facebook?.accountId && !igFbPageId) setIgFbPageId(cfg.facebook.accountId);
    }
  }

  async function handleDiscoverInstagram() {
    if (!igToken.trim()) {
      setError("Paste your Meta Page Access Token first.");
      return;
    }
    setIgBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/instagram-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "discover", token: igToken.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not auto-detect Instagram account.");
        return;
      }
      const list = json.accounts ?? [];
      setIgDiscovered(list);
      if (list.length === 0) {
        setError(
          "No linked Instagram Business account was returned for this token. Ensure @moieducentre is a Professional account linked to your Facebook Page."
        );
      } else {
        const preferred =
          list.find((a: { instagramUsername: string }) =>
            a.instagramUsername.toLowerCase().includes("moieducentre")
          ) ?? list[0];
        setIgAccountId(preferred.instagramAccountId);
        setIgFbPageId(preferred.facebookPageId);
        setNotice(
          `Detected @${preferred.instagramUsername} (IG ID: ${preferred.instagramAccountId}). Click Connect & Sync to finish.`
        );
      }
    } finally {
      setIgBusy(false);
    }
  }

  async function handleConnectInstagram(e: React.FormEvent) {
    e.preventDefault();
    setIgBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/instagram-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "connect",
          instagramAccountId: igAccountId.trim(),
          facebookPageId: igFbPageId.trim() || undefined,
          token: igToken.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not connect Instagram.");
        return;
      }
      if (json.data) setData(json.data);
      setIgToken("");
      await loadIgConfig();
      setNotice("Instagram (@moieducentre) connected and synced cleanly.");
    } finally {
      setIgBusy(false);
    }
  }

  async function loadLiConfig() {
    const res = await fetch("/api/sm-leads/linkedin-connect", { cache: "no-store" });
    if (res.ok) {
      const cfg = await res.json();
      setLiConfig(cfg);
      if (cfg.linkedin?.organizationId) {
        setLiOrgId(cfg.linkedin.organizationId);
      } else if (cfg.defaultOrganizationId && !liOrgId) {
        setLiOrgId(cfg.defaultOrganizationId);
      }
    }
  }

  async function handleDiscoverLinkedIn() {
    if (!liToken.trim()) {
      setError("Paste your LinkedIn OAuth Access Token first.");
      return;
    }
    setLiBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/linkedin-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "discover", accessToken: liToken.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not auto-detect LinkedIn Organization.");
        return;
      }
      const list = json.organizations ?? [];
      setLiDiscovered(list);
      if (list.length === 0) {
        setError(
          "No administered LinkedIn Organizations were returned for this token. You can keep Organization ID 34716974 and click Connect & Sync LinkedIn."
        );
      } else {
        const preferred =
          list.find(
            (o: { organizationId: string; name: string }) =>
              o.organizationId === "34716974" || o.name.toLowerCase().includes("moi")
          ) ?? list[0];
        setLiOrgId(preferred.organizationId);
        setNotice(
          `Detected ${preferred.name} (Org ID: ${preferred.organizationId}). Click Connect & Sync LinkedIn to finish.`
        );
      }
    } finally {
      setLiBusy(false);
    }
  }

  async function handleConnectLinkedIn(e: React.FormEvent) {
    e.preventDefault();
    setLiBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/linkedin-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "connect",
          organizationId: liOrgId.trim() || "34716974",
          accessToken: liToken.trim() || undefined,
          clientSecret: liClientSecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not connect LinkedIn.");
        return;
      }
      if (json.data) setData(json.data);
      setLiToken("");
      setLiClientSecret("");
      await loadLiConfig();
      const synced = json.syncResult?.synced ?? 0;
      setNotice(
        synced > 0
          ? `LinkedIn (Org ${liOrgId.trim() || "34716974"}) connected and synced ${synced} lead(s).`
          : `LinkedIn (Org ${liOrgId.trim() || "34716974"}) connected and verified cleanly.`
      );
    } finally {
      setLiBusy(false);
    }
  }

  async function loadTtConfig() {
    const res = await fetch("/api/sm-leads/tiktok-connect", { cache: "no-store" });
    if (res.ok) {
      const cfg = await res.json();
      setTtConfig(cfg);
      if (cfg.tiktok?.advertiserId && !ttAdvertiserId) setTtAdvertiserId(cfg.tiktok.advertiserId);
      if (cfg.tiktok?.appId && !ttAppId) setTtAppId(cfg.tiktok.appId);
    }
  }

  async function handleDiscoverTikTok() {
    if (!ttToken.trim()) {
      setError("Paste your TikTok Marketing API Access Token first.");
      return;
    }
    setTtBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/tiktok-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "discover",
          accessToken: ttToken.trim(),
          appId: ttAppId.trim() || undefined,
          appSecret: ttAppSecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not auto-detect TikTok Advertiser IDs.");
        return;
      }
      const list = json.advertisers ?? [];
      setTtDiscovered(list);
      if (list.length === 0) {
        setError(
          "No TikTok Advertiser accounts were returned for this token. Enter your numeric Advertiser ID from TikTok Ads Manager directly."
        );
      } else {
        setTtAdvertiserId(list[0].advertiserId);
        setNotice(
          `Detected ${list[0].advertiserName} (Advertiser ID: ${list[0].advertiserId}). Click Connect & Save TikTok to finish.`
        );
      }
    } finally {
      setTtBusy(false);
    }
  }

  async function handleConnectTikTok(e: React.FormEvent) {
    e.preventDefault();
    setTtBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads/tiktok-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "connect",
          advertiserId: ttAdvertiserId.trim() || undefined,
          accessToken: ttToken.trim() || undefined,
          appId: ttAppId.trim() || undefined,
          appSecret: ttAppSecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not connect TikTok.");
        return;
      }
      if (json.data) setData(json.data);
      setTtToken("");
      setTtAppSecret("");
      await loadTtConfig();
      setNotice("TikTok (@moieducentre) saved and verified cleanly.");
    } finally {
      setTtBusy(false);
    }
  }

  async function handleSyncConnected() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_connected" }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Sync failed.");
        return;
      }
      if (json.data) setData(json.data);
      setNotice("Connected social accounts synced.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCaptureLead(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sm-leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "capture",
          platform: capPlatform,
          campaignOrAccount: capCampaign,
          fullName: capName,
          phone: capPhone || null,
          email: capEmail || null,
          interestedClass: capClass || null,
          enquiryMessage: capMessage,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save social lead.");
        return;
      }
      if (json.data) setData(json.data);
      setCaptureOpen(false);
      setCapName("");
      setCapPhone("");
      setCapEmail("");
      setCapClass("");
      setCapMessage("");
      setNotice(
        json.created?.isDuplicate
          ? `Lead ${json.created.leadCode} captured and flagged as Duplicate.`
          : `Lead ${json.created?.leadCode ?? ""} captured into SM Leads.`
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveReview(markReviewed: boolean, overrideStatus?: SmLeadStatus) {
    if (!activeLead) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sm-leads/${activeLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markReviewed,
          status:
            overrideStatus ??
            (activeLead.status === "Transferred" ? undefined : revStatus),
          fullName: revName,
          phone: revPhone || null,
          email: revEmail || null,
          interestedClass: revClass || null,
          gradeId: revGradeId || null,
          intakeId: revIntakeId || null,
          assignedTo: revAssignedTo || null,
          reviewNotes: revNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not save review.");
        return;
      }
      await refreshDashboard();
      setNotice(
        markReviewed
          ? `Lead ${activeLead.leadCode} reviewed and saved. Ready for transfer.`
          : `Lead ${activeLead.leadCode} updated.`
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleTransfer(destination: "inquiries" | "applications") {
    if (!activeLead) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/sm-leads/${activeLead.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          destination,
          childName: transferChildName.trim() || undefined,
          gradeId: revGradeId || undefined,
          intakeId: revIntakeId || undefined,
          phone: revPhone.trim() || undefined,
          notes: revNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not transfer lead.");
        return;
      }
      await refreshDashboard();
      setTransferMenuOpen(false);
      setNotice(
        destination === "applications"
          ? `Lead ${activeLead.leadCode} transferred to Applications (${json.reference}).`
          : `Lead ${activeLead.leadCode} transferred to Inquiries (${json.reference}).`
      );
    } finally {
      setBusy(false);
    }
  }

  const filteredLeads = useMemo(() => {
    const query = q.trim().toLowerCase();
    return data.leads.filter((l) => {
      if (platformFilter !== "all" && l.platform !== platformFilter) return false;
      if (statusFilter === "unreviewed") {
        if (
          l.reviewedAt ||
          l.status === "Transferred" ||
          l.status === "Duplicate" ||
          l.status === "Rejected"
        ) {
          return false;
        }
      } else if (statusFilter !== "all" && l.status !== statusFilter) {
        return false;
      }
      if (assignedFilter !== "all") {
        if (assignedFilter === "unassigned" && l.assignedTo) return false;
        if (assignedFilter !== "unassigned" && l.assignedTo !== assignedFilter) return false;
      }
      if (query) {
        const hay = [
          l.leadCode,
          l.fullName,
          l.phone ?? "",
          l.email ?? "",
          l.platform,
          l.campaignOrAccount,
          l.interestedClass ?? "",
          l.enquiryMessage,
          l.assignedToName ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data.leads, q, platformFilter, statusFilter, assignedFilter]);

  const canTransferActive =
    Boolean(activeLead) &&
    data.canManage &&
    Boolean(activeLead?.reviewedAt) &&
    activeLead?.status !== "Transferred" &&
    activeLead?.status !== "Duplicate" &&
    activeLead?.status !== "Rejected";

  return (
    <div className="flex flex-col gap-6 max-w-[1320px] mx-auto">
      <PageHeader
        eyebrow="Lead Capture · Social Media Accounts"
        title="SM Leads"
        subtitle="Centralised capture from Facebook, Instagram, TikTok, LinkedIn and YouTube. Review every lead before transferring to Inquiries or Applications."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                const next = !webhookOpen;
                setWebhookOpen(next);
                if (next && !igConfig) void loadIgConfig();
                if (next && !liConfig) void loadLiConfig();
                if (next && !ttConfig) void loadTtConfig();
              }}
            >
              <Share2 className="w-4 h-4" aria-hidden="true" />
              IG, LinkedIn, TikTok &amp; Accounts
            </Button>
            {data.canManage && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() => void handleSyncConnected()}
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  Sync Social Accounts
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setCaptureOpen(true)}
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  Capture SM Lead
                </Button>
              </>
            )}
          </div>
        }
      />

      {error && (
        <NotificationBanner tone="error" onDismiss={() => setError(null)}>
          {error}
        </NotificationBanner>
      )}
      {notice && (
        <NotificationBanner tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </NotificationBanner>
      )}

      {/* 6 Required Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <MetricCard
          label="Total Leads"
          value={String(data.summary.total)}
          caption="All captured SM leads"
          icon={<Share2 className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="New Leads"
          value={String(data.summary.newLeads)}
          caption="Awaiting first review"
          icon={<Sparkles className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Unreviewed"
          value={String(data.summary.unreviewed)}
          caption="Must review to transfer"
          icon={<Clock className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Qualified"
          value={String(data.summary.qualified)}
          caption="Ready for transfer"
          icon={<ShieldCheck className="w-4 h-4" aria-hidden="true" />}
          accent="green"
        />
        <MetricCard
          label="Transferred"
          value={String(data.summary.transferred)}
          caption="Moved to CRM modules"
          icon={<CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Duplicates"
          value={String(data.summary.duplicates)}
          caption="Auto-flagged matches"
          icon={<Copy className="w-4 h-4" aria-hidden="true" />}
          accent="red"
        />
      </div>

      {/* Connected MEC Social Accounts & Webhook Panel */}
      {webhookOpen && (
        <Card>
          <CardHeader
            title="Connected MEC Social Media Accounts & Lead Webhook"
            subtitle="All leads from Meta (Facebook/Instagram), TikTok, LinkedIn and YouTube flow into this dashboard."
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mb-4">
            {data.connectedAccounts.map((acc) => (
              <a
                key={acc.platform}
                href={acc.url}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-3.5 no-underline hover:border-[#2457C5]/40 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--mec-ink)]">
                    {acc.name}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5 text-[var(--mec-muted)]" aria-hidden="true" />
                </div>
                <div className="text-[12px] text-[#2457C5] font-medium truncate mt-0.5">
                  {acc.handle}
                </div>
                <div className="mt-2">
                  <StatusPill
                    tone={acc.connected ? "done" : "due_soon"}
                    label={acc.connected ? "API Connected" : "Webhook / Sync Ready"}
                  />
                </div>
              </a>
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Path 1 & 3: Live Instagram Bio Link + Real-Time Meta Webhook */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3.5 text-[12.5px]">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    1. Live Instagram Bio &amp; Story Link (@moieducentre)
                  </span>
                  <StatusPill tone="done" label="Live Now" />
                </div>
                <p className="m-0 text-[12px] text-[var(--mec-muted)] mb-2">
                  Add this link to <strong>instagram.com/moieducentre</strong> Bio or Story Link Stickers. Every submission lands directly in SM Leads below.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[200px] rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                    {igConfig?.bioCaptureUrl ?? "https://educrm-snowy.vercel.app/ig"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const url = igConfig?.bioCaptureUrl ?? "https://educrm-snowy.vercel.app/ig";
                      void navigator.clipboard?.writeText(url);
                      setCopiedBio(true);
                      setTimeout(() => setCopiedBio(false), 2000);
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedBio ? "Copied" : "Copy"}
                  </Button>
                  <a
                    href="/ig"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                  >
                    Open
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--mec-line)]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    2. Real-Time Meta Webhook (Comments, DMs &amp; Lead Ads)
                  </span>
                  <StatusPill
                    tone={igConfig?.webhookSecretConfigured ? "done" : "due_soon"}
                    label={igConfig?.webhookSecretConfigured ? "Verify Token Active" : "Ready"}
                  />
                </div>
                <code className="block rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                  {igConfig?.webhookCallbackUrl ?? "https://educrm-snowy.vercel.app/api/webhooks/social"}
                </code>
                <p className="m-0 mt-1.5 text-[11.5px] text-[var(--mec-muted)]">
                  Handles official Meta <code>instagram</code> (comments &amp; messages), <code>page</code> (leadgen), and Zapier/Make JSON payloads.
                </p>
              </div>
            </div>

            {/* Path 2: Direct Meta Graph API Connect for @moieducentre */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3 text-[12.5px]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[var(--mec-ink)]">
                    3. Connect @moieducentre via Meta Graph API
                  </div>
                  <div className="text-[11.5px] text-[var(--mec-muted)]">
                    Pull comments, replies &amp; Instagram DMs directly (tokens encrypted with AES-256-GCM).
                  </div>
                </div>
                <StatusPill
                  tone={igConfig?.instagram?.enabled ? "done" : "due_soon"}
                  label={igConfig?.instagram?.enabled ? "API Connected" : "Not Connected"}
                />
              </div>

              {igConfig?.canConfigure ? (
                <form onSubmit={handleConnectInstagram} className="flex flex-col gap-2.5">
                  <div>
                    <FieldLabel>Meta Page Access Token</FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        type="password"
                        value={igToken}
                        onChange={(e) => setIgToken(e.target.value)}
                        placeholder={
                          igConfig?.instagram?.enabled
                            ? "Saved (paste new token to replace)"
                            : "Paste Meta Page Access Token..."
                        }
                        className="!min-h-[38px] text-[12.5px]"
                      />
                      <Button
                        type="button"
                        variant="blue"
                        size="sm"
                        loading={igBusy}
                        onClick={() => void handleDiscoverInstagram()}
                      >
                        Auto-Detect
                      </Button>
                    </div>
                  </div>

                  {igDiscovered.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {igDiscovered.map((a) => (
                        <button
                          key={a.instagramAccountId}
                          type="button"
                          onClick={() => {
                            setIgAccountId(a.instagramAccountId);
                            setIgFbPageId(a.facebookPageId);
                          }}
                          className="rounded-full border border-[#2457C5] bg-[var(--mec-purple-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[#2457C5] cursor-pointer"
                        >
                          @{a.instagramUsername} ({a.instagramAccountId})
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <FieldLabel>Instagram Business Account ID</FieldLabel>
                      <Input
                        value={igAccountId}
                        onChange={(e) => setIgAccountId(e.target.value)}
                        placeholder="e.g. 17841400..."
                        required
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                    <div>
                      <FieldLabel>Linked Facebook Page ID (for DMs)</FieldLabel>
                      <Input
                        value={igFbPageId}
                        onChange={(e) => setIgFbPageId(e.target.value)}
                        placeholder="Optional numeric Page ID"
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button type="submit" variant="primary" size="sm" loading={igBusy}>
                      Connect &amp; Sync @moieducentre
                    </Button>
                  </div>
                </form>
              ) : (
                <p className="m-0 text-[12px] text-[var(--mec-muted)]">
                  Communications/ICT Officer, Admin, or Super Admin can paste the Meta Page Access Token here to connect @moieducentre.
                </p>
              )}
            </div>
          </div>

          {/* LinkedIn (Moi Educational Centre · Org ID 34716974) Live Capture & Lead Sync */}
          <div className="mt-4 pt-4 border-t border-[var(--mec-line)] grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* LinkedIn Path 1 & 2: Live Page CTA Link + Official Lead Sync Webhook */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3.5 text-[12.5px]">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    1. Live LinkedIn Page CTA &amp; Post Link (Org 34716974)
                  </span>
                  <StatusPill tone="done" label="Live Now" />
                </div>
                <p className="m-0 text-[12px] text-[var(--mec-muted)] mb-2">
                  Set this URL as your LinkedIn Page <strong>Custom Button (Learn more / Register)</strong> or attach it to LinkedIn posts. Every enquiry lands directly in SM Leads below.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[200px] rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                    {liConfig?.ctaCaptureUrl ?? "https://educrm-snowy.vercel.app/linkedin"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const url =
                        liConfig?.ctaCaptureUrl ?? "https://educrm-snowy.vercel.app/linkedin";
                      void navigator.clipboard?.writeText(url);
                      setCopiedLiCta(true);
                      setTimeout(() => setCopiedLiCta(false), 2000);
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedLiCta ? "Copied" : "Copy"}
                  </Button>
                  <a
                    href="/linkedin"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                  >
                    Open
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                  <a
                    href={
                      liConfig?.adminDashboardUrl ??
                      "https://www.linkedin.com/company/34716974/admin/dashboard/"
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                  >
                    LinkedIn Admin
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--mec-line)]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    2. Official LinkedIn Lead Sync Webhook
                  </span>
                  <StatusPill
                    tone={liConfig?.signingSecretConfigured ? "done" : "due_soon"}
                    label={liConfig?.signingSecretConfigured ? "HMAC Active" : "Ready"}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[200px] rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                    {liConfig?.webhookCallbackUrl ??
                      "https://educrm-snowy.vercel.app/api/webhooks/linkedin"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const url =
                        liConfig?.webhookCallbackUrl ??
                        "https://educrm-snowy.vercel.app/api/webhooks/linkedin";
                      void navigator.clipboard?.writeText(url);
                      setCopiedLiWebhook(true);
                      setTimeout(() => setCopiedLiWebhook(false), 2000);
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedLiWebhook ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="m-0 mt-1.5 text-[11.5px] text-[var(--mec-muted)]">
                  Handles LinkedIn <code>GET ?challengeCode=...</code> HMAC-SHA256 validation, <code>X-LI-Signature</code> <code>LEAD_ACTION</code> webhooks, and Zapier/Make LinkedIn Lead Gen Form relays.
                </p>
              </div>
            </div>

            {/* LinkedIn Path 3: Direct Marketing API Connect */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3 text-[12.5px]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[var(--mec-ink)]">
                    3. Connect Moi Educational Centre via LinkedIn Lead Sync API
                  </div>
                  <div className="text-[11.5px] text-[var(--mec-muted)]">
                    Pull LinkedIn Lead Gen Form submissions automatically for <code>urn:li:organization:{liOrgId || "34716974"}</code> (encrypted with AES-256-GCM).
                  </div>
                </div>
                <StatusPill
                  tone={liConfig?.linkedin?.enabled || liConfig?.linkedin?.hasClientSecret ? "done" : "due_soon"}
                  label={
                    liConfig?.linkedin?.enabled
                      ? "API Connected"
                      : liConfig?.linkedin?.hasClientSecret
                        ? "Webhook Secret Saved"
                        : "Not Connected"
                  }
                />
              </div>

              {liConfig?.canConfigure ? (
                <form onSubmit={handleConnectLinkedIn} className="flex flex-col gap-2.5">
                  <div>
                    <FieldLabel>LinkedIn OAuth Access Token</FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        type="password"
                        value={liToken}
                        onChange={(e) => setLiToken(e.target.value)}
                        placeholder={
                          liConfig?.linkedin?.hasToken
                            ? "Saved (paste new token to replace)"
                            : "Paste LinkedIn OAuth Access Token..."
                        }
                        className="!min-h-[38px] text-[12.5px]"
                      />
                      <Button
                        type="button"
                        variant="blue"
                        size="sm"
                        loading={liBusy}
                        onClick={() => void handleDiscoverLinkedIn()}
                      >
                        Auto-Detect
                      </Button>
                    </div>
                  </div>

                  {liDiscovered.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {liDiscovered.map((org) => (
                        <button
                          key={org.organizationId}
                          type="button"
                          onClick={() => setLiOrgId(org.organizationId)}
                          className="rounded-full border border-[#2457C5] bg-[var(--mec-purple-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[#2457C5] cursor-pointer"
                        >
                          {org.name} ({org.organizationId})
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <FieldLabel>LinkedIn Organization ID</FieldLabel>
                      <Input
                        value={liOrgId}
                        onChange={(e) => setLiOrgId(e.target.value)}
                        placeholder="34716974"
                        required
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                    <div>
                      <FieldLabel>LinkedIn App Client Secret (for Webhook HMAC)</FieldLabel>
                      <Input
                        type="password"
                        value={liClientSecret}
                        onChange={(e) => setLiClientSecret(e.target.value)}
                        placeholder={
                          liConfig?.linkedin?.hasClientSecret
                            ? "Saved (optional update)"
                            : "Optional Developer App Secret"
                        }
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                  </div>

                  {liConfig?.linkedin?.lastError && (
                    <div className="text-[11.5px] text-[#C62828]">
                      Last sync note: {liConfig.linkedin.lastError}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button type="submit" variant="primary" size="sm" loading={liBusy}>
                      Connect &amp; Sync LinkedIn
                    </Button>
                  </div>
                </form>
              ) : (
                <p className="m-0 text-[12px] text-[var(--mec-muted)]">
                  Communications/ICT Officer, Admin, or Super Admin can connect the LinkedIn Lead Sync API here.
                </p>
              )}
            </div>
          </div>

          {/* TikTok (@moieducentre) Live Bio Link, Lead Gen Webhook & Marketing API */}
          <div className="mt-4 pt-4 border-t border-[var(--mec-line)] grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* TikTok Path 1 & 2: Live Bio/Video Link + Official Lead Gen Webhook */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3.5 text-[12.5px]">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    1. Live TikTok Bio &amp; Video Link (@moieducentre)
                  </span>
                  <StatusPill tone="done" label="Live Now" />
                </div>
                <p className="m-0 text-[12px] text-[var(--mec-muted)] mb-2">
                  Add this link to your <strong>TikTok Business Account Bio (Website)</strong>, pinned comments, or TikTok ads. Every submission lands straight in SM Leads under TikTok.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[200px] rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                    {ttConfig?.bioCaptureUrl ?? "https://educrm-snowy.vercel.app/tiktok"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const url =
                        ttConfig?.bioCaptureUrl ?? "https://educrm-snowy.vercel.app/tiktok";
                      void navigator.clipboard?.writeText(url);
                      setCopiedTtBio(true);
                      setTimeout(() => setCopiedTtBio(false), 2000);
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedTtBio ? "Copied" : "Copy"}
                  </Button>
                  <a
                    href="/tiktok"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                  >
                    Open
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                  <a
                    href={ttConfig?.tiktokUrl ?? "https://www.tiktok.com/@moieducentre"}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] font-medium text-[#2457C5] no-underline hover:border-[#2457C5]"
                  >
                    TikTok Profile
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--mec-line)]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[var(--mec-ink)]">
                    2. Official TikTok Lead Generation Webhook
                  </span>
                  <StatusPill
                    tone={ttConfig?.signingSecretConfigured ? "done" : "due_soon"}
                    label={ttConfig?.signingSecretConfigured ? "HMAC Active" : "Ready"}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="flex-1 min-w-[200px] rounded-[8px] bg-[var(--mec-surface)] border border-[var(--mec-line)] px-3 py-2 text-[12px] text-[#2457C5] break-all">
                    {ttConfig?.webhookCallbackUrl ??
                      "https://educrm-snowy.vercel.app/api/webhooks/tiktok"}
                  </code>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const url =
                        ttConfig?.webhookCallbackUrl ??
                        "https://educrm-snowy.vercel.app/api/webhooks/tiktok";
                      void navigator.clipboard?.writeText(url);
                      setCopiedTtWebhook(true);
                      setTimeout(() => setCopiedTtWebhook(false), 2000);
                    }}
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    {copiedTtWebhook ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="m-0 mt-1.5 text-[11.5px] text-[var(--mec-muted)]">
                  Handles official TikTok Instant Form <code>TikTok-Signature</code> HMAC webhooks, TikTok Business Center CRM webhooks, and Zapier/Make TikTok Lead Gen relays.
                </p>
              </div>
            </div>

            {/* TikTok Path 3: Direct TikTok Marketing API / Business Center Connect */}
            <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-3 text-[12.5px]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[var(--mec-ink)]">
                    3. Connect @moieducentre via TikTok Business / Lead Gen API
                  </div>
                  <div className="text-[11.5px] text-[var(--mec-muted)]">
                    Save your TikTok App Secret (for Webhook HMAC) or connect your TikTok Ads Manager Advertiser ID (encrypted with AES-256-GCM).
                  </div>
                </div>
                <StatusPill
                  tone={ttConfig?.tiktok?.enabled ? "done" : ttConfig?.tiktok?.hasAppSecret ? "done" : "due_soon"}
                  label={
                    ttConfig?.tiktok?.enabled
                      ? "API Connected"
                      : ttConfig?.tiktok?.hasAppSecret
                        ? "Webhook Secret Saved"
                        : "Not Connected"
                  }
                />
              </div>

              {ttConfig?.canConfigure ? (
                <form onSubmit={handleConnectTikTok} className="flex flex-col gap-2.5">
                  <div>
                    <FieldLabel>TikTok Marketing API Access Token (optional for webhook-only)</FieldLabel>
                    <div className="flex gap-2">
                      <Input
                        type="password"
                        value={ttToken}
                        onChange={(e) => setTtToken(e.target.value)}
                        placeholder={
                          ttConfig?.tiktok?.hasToken
                            ? "Saved (paste new token to replace)"
                            : "Paste TikTok Marketing API Access Token..."
                        }
                        className="!min-h-[38px] text-[12.5px]"
                      />
                      <Button
                        type="button"
                        variant="blue"
                        size="sm"
                        loading={ttBusy}
                        onClick={() => void handleDiscoverTikTok()}
                      >
                        Auto-Detect
                      </Button>
                    </div>
                  </div>

                  {ttDiscovered.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {ttDiscovered.map((adv) => (
                        <button
                          key={adv.advertiserId}
                          type="button"
                          onClick={() => setTtAdvertiserId(adv.advertiserId)}
                          className="rounded-full border border-[#2457C5] bg-[var(--mec-purple-tint)] px-2.5 py-1 text-[11.5px] font-medium text-[#2457C5] cursor-pointer"
                        >
                          {adv.advertiserName} ({adv.advertiserId})
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <FieldLabel>Advertiser ID</FieldLabel>
                      <Input
                        value={ttAdvertiserId}
                        onChange={(e) => setTtAdvertiserId(e.target.value)}
                        placeholder="Numeric Ads ID"
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                    <div>
                      <FieldLabel>TikTok App ID</FieldLabel>
                      <Input
                        value={ttAppId}
                        onChange={(e) => setTtAppId(e.target.value)}
                        placeholder="Optional App ID"
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                    <div>
                      <FieldLabel>App Secret (Webhook HMAC)</FieldLabel>
                      <Input
                        type="password"
                        value={ttAppSecret}
                        onChange={(e) => setTtAppSecret(e.target.value)}
                        placeholder={
                          ttConfig?.tiktok?.hasAppSecret
                            ? "Saved (optional update)"
                            : "TikTok App Secret"
                        }
                        className="!min-h-[38px] text-[12.5px]"
                      />
                    </div>
                  </div>

                  {ttConfig?.tiktok?.lastError && (
                    <div className="text-[11.5px] text-[#C62828]">
                      Last sync note: {ttConfig.tiktok.lastError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <a
                      href={ttConfig?.adsManagerUrl ?? "https://ads.tiktok.com/i18n/tools/leads"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-[#2457C5] no-underline hover:underline"
                    >
                      Open TikTok Leads Center
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
                    <Button type="submit" variant="primary" size="sm" loading={ttBusy}>
                      Connect &amp; Save TikTok
                    </Button>
                  </div>
                </form>
              ) : (
                <p className="m-0 text-[12px] text-[var(--mec-muted)]">
                  Communications/ICT Officer, Admin, or Super Admin can connect TikTok Lead Generation here.
                </p>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* Search & Filters */}
      <Card className="!p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[230px]">
          <Search
            className="w-4 h-4 text-[var(--mec-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by Lead ID, name, phone, email, campaign, class or message..."
            className="w-full min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] pl-9 pr-3 text-[13px] text-[var(--mec-ink)]"
          />
        </div>

        <select
          aria-label="Filter by platform"
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All platforms</option>
          {SM_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {SM_PLATFORM_LABELS[p]}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by lead status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All statuses</option>
          <option value="unreviewed">Unreviewed only</option>
          {SM_LEAD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by assigned staff"
          value={assignedFilter}
          onChange={(e) => setAssignedFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All staff</option>
          <option value="unassigned">Unassigned</option>
          {data.meta.staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </Card>

      {/* SM Leads Table */}
      <Card>
        <CardHeader
          title={`Incoming Social Media Leads (${filteredLeads.length})`}
          subtitle="Open any lead to review enquiry details, verify duplicates, and transfer to Inquiries or Applications."
        />
        {filteredLeads.length === 0 ? (
          <EmptyState
            icon={<Share2 className="w-5 h-5" aria-hidden="true" />}
            title="No social media leads match the current view"
            description="Incoming leads from Facebook, Instagram, TikTok, LinkedIn and connected ad campaigns will appear here automatically."
            className="border-0 bg-transparent py-10"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Lead ID &amp; Date</th>
                  <th className="text-left font-semibold py-2.5 px-3">Lead Details</th>
                  <th className="text-left font-semibold py-2.5 px-3">Platform &amp; Campaign</th>
                  <th className="text-left font-semibold py-2.5 px-3">Interested Class</th>
                  <th className="text-left font-semibold py-2.5 px-3">Enquiry Message</th>
                  <th className="text-left font-semibold py-2.5 px-3">Status</th>
                  <th className="text-left font-semibold py-2.5 px-3">Assigned Staff</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filteredLeads.map((lead) => (
                  <tr
                    key={lead.id}
                    className="hover:bg-[var(--mec-surface-subtle)] transition-colors"
                  >
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <div className="font-semibold text-[#2457C5]">{lead.leadCode}</div>
                      <div className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(lead.receivedAt)}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[var(--mec-ink)]">{lead.fullName}</div>
                      <div className="text-[11.5px] text-[var(--mec-muted)]">
                        {lead.phone || "No phone"} {lead.email ? `· ${lead.email}` : ""}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                        {SM_PLATFORM_LABELS[lead.platform]}
                      </span>
                      <div className="text-[11.5px] text-[var(--mec-muted)] mt-1 max-w-[180px] truncate">
                        {lead.campaignOrAccount}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-[var(--mec-ink)]">
                      {lead.interestedClass || <span className="text-[var(--mec-muted)]">TBC</span>}
                    </td>
                    <td className="py-3 px-3 max-w-[230px]">
                      <div className="line-clamp-2 text-[var(--mec-muted)]">
                        {lead.enquiryMessage || "—"}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="flex flex-col gap-1 items-start">
                        <StatusPill tone={statusPillTone(lead.status)} label={lead.status} />
                        {!lead.reviewedAt && lead.status !== "Transferred" && (
                          <span className="text-[10.5px] text-[var(--mec-muted)]">Unreviewed</span>
                        )}
                        {lead.transferredDestination && (
                          <span className="text-[10.5px] font-medium text-[#2457C5]">
                            → {lead.transferredDestination === "applications" ? "Applications" : "Inquiries"}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-[var(--mec-muted)]">
                      {lead.assignedToName || "Unassigned"}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant={lead.status === "Transferred" ? "secondary" : "primary"}
                        onClick={() => openReview(lead)}
                      >
                        {lead.status === "Transferred"
                          ? "View History"
                          : data.canManage
                            ? "Review & Transfer"
                            : "Inspect"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Capture SM Lead Modal */}
      {captureOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Capture social media lead"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[580px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="m-0 text-[18px] font-semibold text-[var(--mec-ink)]">
                  Capture Social Media Lead
                </h2>
                <p className="m-0 text-[12.5px] text-[var(--mec-muted)]">
                  Log a lead from any connected MEC social media platform for review &amp; transfer.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCaptureOpen(false)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center text-[var(--mec-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCaptureLead} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="sm-plat" required>
                  Social Platform
                </FieldLabel>
                <Select
                  id="sm-plat"
                  value={capPlatform}
                  onChange={(e) => {
                    const p = e.target.value as SmPlatform;
                    setCapPlatform(p);
                    const acc = data.connectedAccounts.find((a) => a.platform === p);
                    if (acc) setCapCampaign(acc.handle);
                  }}
                >
                  {SM_PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {SM_PLATFORM_LABELS[p]}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="sm-camp" required>
                  Campaign or Account
                </FieldLabel>
                <Input
                  id="sm-camp"
                  required
                  value={capCampaign}
                  onChange={(e) => setCapCampaign(e.target.value)}
                  placeholder="e.g. @moieducentre or Term 1 2027 Ad"
                />
              </div>
              <div>
                <FieldLabel htmlFor="sm-name" required>
                  Full Name
                </FieldLabel>
                <Input
                  id="sm-name"
                  required
                  value={capName}
                  onChange={(e) => setCapName(e.target.value)}
                  placeholder="Parent or guardian name"
                />
              </div>
              <div>
                <FieldLabel htmlFor="sm-phone">Phone Number</FieldLabel>
                <Input
                  id="sm-phone"
                  value={capPhone}
                  onChange={(e) => setCapPhone(e.target.value)}
                  placeholder="0700 000 000"
                />
              </div>
              <div>
                <FieldLabel htmlFor="sm-email">Email Address</FieldLabel>
                <Input
                  id="sm-email"
                  type="email"
                  value={capEmail}
                  onChange={(e) => setCapEmail(e.target.value)}
                  placeholder="parent@example.com"
                />
              </div>
              <div>
                <FieldLabel htmlFor="sm-class">Interested Class / Level</FieldLabel>
                <Input
                  id="sm-class"
                  value={capClass}
                  onChange={(e) => setCapClass(e.target.value)}
                  placeholder="e.g. Grade 4, Senior School, Cambridge Year 2"
                />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="sm-msg">Enquiry Message</FieldLabel>
                <textarea
                  id="sm-msg"
                  rows={3}
                  value={capMessage}
                  onChange={(e) => setCapMessage(e.target.value)}
                  placeholder="Paste the comment, DM, or lead form message..."
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-3 text-[13px] text-[var(--mec-ink)]"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-3 border-t border-[var(--mec-line)]">
                <Button type="button" variant="secondary" onClick={() => setCaptureOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy}>
                  Save SM Lead
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Review & Transfer Modal */}
      {activeLead && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Review lead ${activeLead.leadCode}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-[740px] rounded-[20px] border border-[var(--mec-line)] bg-[var(--mec-surface)] p-6 shadow-2xl max-h-[92vh] overflow-y-auto flex flex-col gap-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-[12px] font-semibold text-[#2457C5]">
                    {activeLead.leadCode}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-[var(--mec-blue-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[#2457C5]">
                    {SM_PLATFORM_LABELS[activeLead.platform]}
                  </span>
                  <StatusPill tone={statusPillTone(activeLead.status)} label={activeLead.status} />
                </div>
                <h2 className="m-0 text-[20px] font-semibold text-[var(--mec-ink)]">
                  {activeLead.fullName}
                </h2>
                <p className="m-0 text-[12.5px] text-[var(--mec-muted)]">
                  Campaign / Account: {activeLead.campaignOrAccount} · Received{" "}
                  {formatDateTimeNairobi(activeLead.receivedAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveLeadId(null)}
                className="w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] flex items-center justify-center text-[var(--mec-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(activeLead.duplicateOfLeadId || activeLead.duplicateFamilyId) && (
              <NotificationBanner tone="error">
                Possible duplicate detected:{" "}
                {activeLead.duplicateFamilyId
                  ? "This phone or email already exists in Families."
                  : "Another SM Lead already has this phone/email."}
              </NotificationBanner>
            )}

            <div className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--mec-muted)] mb-1">
                Original Social Media Message
              </div>
              <p className="m-0 text-[13.5px] leading-[21px] text-[var(--mec-ink)] whitespace-pre-wrap">
                {activeLead.enquiryMessage || "No message text captured."}
              </p>
            </div>

            {/* Review Form */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <FieldLabel htmlFor="rev-name">Lead Name</FieldLabel>
                <Input
                  id="rev-name"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revName}
                  onChange={(e) => setRevName(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="rev-phone">Phone Number (required to transfer)</FieldLabel>
                <Input
                  id="rev-phone"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revPhone}
                  onChange={(e) => setRevPhone(e.target.value)}
                  placeholder="0700 000 000"
                />
              </div>
              <div>
                <FieldLabel htmlFor="rev-email">Email</FieldLabel>
                <Input
                  id="rev-email"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revEmail}
                  onChange={(e) => setRevEmail(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="rev-grade">Mapped Grade / Admission Level</FieldLabel>
                <Select
                  id="rev-grade"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revGradeId}
                  onChange={(e) => {
                    setRevGradeId(e.target.value);
                    const g = data.meta.grades.find((x) => x.id === e.target.value);
                    if (g) setRevClass(g.name);
                  }}
                >
                  <option value="">Select grade...</option>
                  {data.meta.grades.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.sectionName} — {g.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="rev-intake">Target Intake (CBC 2027 / Cambridge 2026-2027)</FieldLabel>
                <Select
                  id="rev-intake"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revIntakeId}
                  onChange={(e) => setRevIntakeId(e.target.value)}
                >
                  <option value="">Auto-select current term</option>
                  {data.meta.intakes.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="rev-staff">Assigned Staff Member</FieldLabel>
                <Select
                  id="rev-staff"
                  disabled={!data.canManage}
                  value={revAssignedTo}
                  onChange={(e) => setRevAssignedTo(e.target.value)}
                >
                  <option value="">Unassigned</option>
                  {data.meta.staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="rev-status">Lead Status</FieldLabel>
                <Select
                  id="rev-status"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={revStatus}
                  onChange={(e) => setRevStatus(e.target.value as SmLeadStatus)}
                >
                  {SM_LEAD_STATUSES.filter((s) => s !== "Transferred").map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                  {activeLead.status === "Transferred" && (
                    <option value="Transferred">Transferred</option>
                  )}
                </Select>
              </div>
              <div>
                <FieldLabel htmlFor="rev-child">Learner Name (for transfer)</FieldLabel>
                <Input
                  id="rev-child"
                  disabled={!data.canManage || activeLead.status === "Transferred"}
                  value={transferChildName}
                  onChange={(e) => setTransferChildName(e.target.value)}
                  placeholder="Optional — defaults to parent's child TBC"
                />
              </div>
              <div className="sm:col-span-2">
                <FieldLabel htmlFor="rev-notes">Internal Review Notes</FieldLabel>
                <textarea
                  id="rev-notes"
                  rows={2}
                  disabled={!data.canManage}
                  value={revNotes}
                  onChange={(e) => setRevNotes(e.target.value)}
                  placeholder="Verification summary, parent call notes, readiness for application..."
                  className="w-full rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-2.5 text-[13px] text-[var(--mec-ink)]"
                />
              </div>
            </div>

            {/* Review Gate & Transfer Lead Action Panel */}
            {data.canManage && activeLead.status !== "Transferred" && (
              <div className="rounded-[14px] border border-[var(--mec-line)] bg-[var(--mec-page)] p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px]">
                    {activeLead.reviewedAt ? (
                      <>
                        <UserCheck className="w-4 h-4 text-[var(--mec-done-fg)]" />
                        <span className="font-medium text-[var(--mec-ink)]">
                          Reviewed by {activeLead.reviewedByName ?? "Staff"} on{" "}
                          {formatDateTimeNairobi(activeLead.reviewedAt)}
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="w-4 h-4 text-[#2457C5]" />
                        <span className="font-medium text-[var(--mec-ink)]">
                          Review required before transfer — verify details and click Mark as Reviewed.
                        </span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      loading={busy}
                      onClick={() =>
                        void handleSaveReview(true, revStatus === "New" ? "Qualified" : revStatus)
                      }
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {activeLead.reviewedAt ? "Save Review Changes" : "Mark as Reviewed & Qualify"}
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={!canTransferActive || busy}
                      onClick={() => setTransferMenuOpen((v) => !v)}
                    >
                      <ArrowRightCircle className="w-4 h-4" />
                      Transfer Lead
                    </Button>
                  </div>
                </div>

                {transferMenuOpen && canTransferActive && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[var(--mec-line)]">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTransfer("inquiries")}
                      className="text-left rounded-[12px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-3.5 hover:border-[#2457C5] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#2457C5]">
                        <Users className="w-4 h-4" />
                        A. Transfer to Inquiries
                      </div>
                      <p className="m-0 mt-1 text-[12px] text-[var(--mec-muted)]">
                        Maps contact details, admission interest &amp; social media source into MEC Inquiries / Pipeline.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTransfer("applications")}
                      className="text-left rounded-[12px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] p-3.5 hover:border-[#2457C5] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#2457C5]">
                        <ClipboardList className="w-4 h-4" />
                        B. Transfer to Applications
                      </div>
                      <p className="m-0 mt-1 text-[12px] text-[var(--mec-muted)]">
                        Starts the official MEC Application workflow directly (CBC Term 1, 2027 or Cambridge Term 2, 2026-2027).
                      </p>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Transfer History (Preserved Lead Audit) */}
            {activeLead.status === "Transferred" && (
              <div className="rounded-[14px] border border-[#CBE7D5] bg-[var(--mec-done-bg)] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[13px] text-[var(--mec-done-fg)]">
                  <strong>Transferred to {activeLead.transferredDestination === "applications" ? "Applications" : "Inquiries"}</strong>{" "}
                  by {activeLead.transferredByName ?? "Staff"}{" "}
                  {activeLead.transferredAt ? `on ${formatDateTimeNairobi(activeLead.transferredAt)}` : ""}. Duplicate transfer prevented; original lead preserved.
                </div>
                {activeLead.transferredFamilyId && (
                  <Link
                    href={
                      activeLead.transferredDestination === "applications" &&
                      activeLead.transferredApplicationId
                        ? `/families/${activeLead.transferredFamilyId}/application-form/${activeLead.transferredApplicationId}`
                        : `/families/${activeLead.transferredFamilyId}`
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-[#2457C5] text-white text-[12px] font-medium no-underline"
                  >
                    Open Destination Record
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                )}
              </div>
            )}

            {activeLead.history.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <History className="w-3.5 h-3.5" />
                  Transfer History
                </div>
                <div className="rounded-[12px] border border-[var(--mec-line)] divide-y divide-[var(--mec-line)]">
                  {activeLead.history.map((h) => (
                    <div
                      key={h.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]"
                    >
                      <div>
                        <strong className="text-[var(--mec-ink)]">{h.notes}</strong>
                        <div className="text-[var(--mec-muted)]">
                          By {h.performedByName} · Destination: {h.destination}
                          {h.destinationReference ? ` (${h.destinationReference})` : ""}
                        </div>
                      </div>
                      <span className="text-[11px] text-[var(--mec-muted)]">
                        {formatDateTimeNairobi(h.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
