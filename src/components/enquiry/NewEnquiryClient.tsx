"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, RefreshCw, Tablet, Wifi, WifiOff } from "lucide-react";
import {
  Button,
  Card,
  Input,
  Select,
  Skeleton,
  StatusPill,
} from "@/components/ui/primitives";
import {
  formatPhoneDisplay,
  formatWeekdayDateNairobi,
  normaliseKenyanPhone,
} from "@/lib/format";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import type { PossibleFamilyMatch } from "@/server/services/dedup-service";
import { ConvertToApplicationButton } from "@/components/applications/ConvertToApplicationButton";

type ChannelKey =
  | "telephone"
  | "walk_in"
  | "open_day"
  | "referral"
  | "email"
  | "other_manual";

interface MetaResponse {
  sections: Array<{
    id: string;
    slug: string;
    name: string;
    grades: Array<{ id: string; name: string; sectionId: string }>;
  }>;
  intakes: Array<{
    id: string;
    name: string;
    curriculum?: string;
    year?: number;
    term: number;
    isDefault: boolean;
  }>;
  capacities: Array<{ intakeId: string; gradeId: string; places: number; left: number }>;
  eventSources: Array<{ id: string; name: string }>;
  rotaBySection: Record<string, { userId: string; name: string; reason: string }>;
  consentWording: {
    version: string;
    admissionsText: string;
    marketingText: string;
  };
  /** Due date by channel, which depends on whether the person saving also looks after the family. */
  nextStepDue: Record<ChannelKey, { yours: string; someoneElses: string }>;
  viewerId: string;
}

interface OfflineQueuedEnquiry {
  clientSubmissionId: string;
  queuedAt: string;
  payload: Record<string, unknown>;
  label: string;
}

const OFFLINE_STORAGE_KEY = "mec_one_offline_enquiries_v1";

const CHANNELS: Array<{ key: ChannelKey; label: string }> = [
  { key: "telephone", label: "School Contact / Call-up" },
  { key: "walk_in", label: "Walk-in" },
  { key: "open_day", label: "Open day" },
  { key: "referral", label: "Referral" },
  { key: "email", label: "Email" },
  { key: "other_manual", label: "Social / Website / Other" },
];

const OTHER_CHANNELS = [
  "Instagram (IG)",
  "Facebook (FB)",
  "TikTok",
  "LinkedIn",
  "Website inquiry",
  "Website application",
  "School Contact Number Call-up",
  "WhatsApp",
  "SMS",
  "Web chat",
  "Other",
];

function readOfflineQueue(): OfflineQueuedEnquiry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as OfflineQueuedEnquiry[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(items: OfflineQueuedEnquiry[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(items));
}

export function NewEnquiryClient({
  receptionMode = false,
  embedded = false,
  onSaved,
}: {
  receptionMode?: boolean;
  embedded?: boolean;
  onSaved?: () => void;
}) {
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);

  // Form state
  const [channel, setChannel] = useState<ChannelKey>(
    receptionMode ? "walk_in" : "telephone"
  );
  const [phone, setPhone] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [guardianEmail, setGuardianEmail] = useState("");
  const [estate, setEstate] = useState("");
  const [childName, setChildName] = useState("");
  const [gradeId, setGradeId] = useState("");
  const [intakeId, setIntakeId] = useState("");
  const [whoTookCall, setWhoTookCall] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [otherChannelName, setOtherChannelName] = useState("Instagram (IG)");
  const [notes, setNotes] = useState("");
  const [admissionsConsent, setAdmissionsConsent] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);

  // Duplicate match state
  const [matches, setMatches] = useState<PossibleFamilyMatch[]>([]);
  const [matchLoading, setMatchLoading] = useState(false);
  const [matchDecision, setMatchDecision] = useState<
    | { kind: "undecided" }
    | { kind: "same"; match: PossibleFamilyMatch }
    | { kind: "different" }
  >({ kind: "undecided" });

  // Submit & offline state
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<{
    reference: string;
    familyId: string;
    applicationId: string;
    familyDisplayName: string;
    ownerName: string;
    stage: string;
    referralCodeStatus: "found" | "own" | "unknown" | null;
  } | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedEnquiry[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);

  const matchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load form metadata
  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);
    setOfflineQueue(readOfflineQueue());

    let active = true;
    async function loadMeta() {
      try {
        const res = await fetch("/api/enquiries/meta");
        if (!res.ok) throw new Error("Failed to load options.");
        const data: MetaResponse = await res.json();
        if (!active) return;
        setMeta(data);
        const defaultIntake =
          data.intakes.find((i) => i.isDefault) ?? data.intakes[0];
        if (defaultIntake) setIntakeId(defaultIntake.id);
        if (data.eventSources[0]) setSourceId(data.eventSources[0].id);
      } catch {
        if (active) {
          setMetaError("Could not load grades and intakes. Reload the page to try again.");
        }
      } finally {
        if (active) setMetaLoading(false);
      }
    }
    loadMeta();
    return () => {
      active = false;
    };
  }, []);

  // Sync offline queue when back online
  const syncOfflineQueue = useCallback(async () => {
    const queue = readOfflineQueue();
    if (queue.length === 0 || !navigator.onLine) return;
    setSyncing(true);
    const remaining: OfflineQueuedEnquiry[] = [];
    let syncedCount = 0;

    for (const item of queue) {
      try {
        const res = await fetch("/api/enquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.payload),
        });
        if (res.ok) {
          syncedCount++;
        } else {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }

    writeOfflineQueue(remaining);
    setOfflineQueue(remaining);
    if (syncedCount > 0) {
      setOfflineNotice(
        `Synced ${syncedCount} offline enquir${syncedCount === 1 ? "y" : "ies"} to PREMIUM EDUCATIONAL INSTITUTION CRM.`
      );
    }
    setSyncing(false);
  }, []);

  useEffect(() => {
    function handleOnline() {
      setIsOnline(true);
      syncOfflineQueue();
    }
    function handleOffline() {
      setIsOnline(false);
    }
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [syncOfflineQueue]);

  // Live phone normalisation
  const normalisedPhone = useMemo(() => normaliseKenyanPhone(phone), [phone]);

  // Run match check when phone is complete, email is entered, or name+estate entered
  useEffect(() => {
    if (!isOnline) return;
    const hasEmail = guardianEmail.includes("@") && guardianEmail.includes(".");
    const hasNameAndEstate =
      guardianName.trim().length >= 3 && estate.trim().length >= 3;

    if (!normalisedPhone && !hasEmail && !hasNameAndEstate) {
      setMatches([]);
      setMatchDecision({ kind: "undecided" });
      return;
    }

    if (matchTimerRef.current) clearTimeout(matchTimerRef.current);
    matchTimerRef.current = setTimeout(async () => {
      setMatchLoading(true);
      try {
        const res = await fetch("/api/enquiries/match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone: normalisedPhone ?? undefined,
            email: hasEmail ? guardianEmail : undefined,
            guardianName: guardianName.trim() || undefined,
            estate: estate.trim() || undefined,
            gradeId: gradeId || undefined,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          const found: PossibleFamilyMatch[] = data.matches ?? [];
          setMatches(found);
          setMatchDecision((prev) => {
            if (prev.kind === "same") {
              const refreshed = found.find(
                (m) => m.familyId === prev.match.familyId
              );
              if (refreshed) return { kind: "same", match: refreshed };
            }
            return { kind: "undecided" };
          });
        }
      } finally {
        setMatchLoading(false);
      }
    }, 250);

    return () => {
      if (matchTimerRef.current) clearTimeout(matchTimerRef.current);
    };
  }, [normalisedPhone, guardianEmail, guardianName, estate, gradeId, isOnline]);

  // Selected grade, section, intake & places left
  const selectedGradeInfo = useMemo(() => {
    if (!meta || !gradeId) return null;
    for (const sec of meta.sections) {
      const g = sec.grades.find((gr) => gr.id === gradeId);
      if (g) return { section: sec, grade: g };
    }
    return null;
  }, [meta, gradeId]);

  const selectedIntake = useMemo(
    () => meta?.intakes.find((i) => i.id === intakeId) ?? null,
    [meta, intakeId]
  );

  const selectedCapacity = useMemo(() => {
    if (!meta || !gradeId || !intakeId) return null;
    return (
      meta.capacities.find(
        (c) => c.gradeId === gradeId && c.intakeId === intakeId
      ) ?? null
    );
  }, [meta, gradeId, intakeId]);

  const previewOwner = useMemo(() => {
    if (matchDecision.kind === "same") {
      if (matchDecision.match.resolvedOwnerName) {
        return {
          userId: matchDecision.match.resolvedOwnerId,
          heading: `Goes to ${matchDecision.match.resolvedOwnerName}`,
          reason:
            matchDecision.match.resolvedOwnerReason ??
            "They already look after this family",
        };
      }
      return {
        userId: null,
        heading: "Goes to the next officer",
        reason: "Choose a grade to see who",
      };
    }
    if (selectedGradeInfo && meta?.rotaBySection[selectedGradeInfo.section.id]) {
      const r = meta.rotaBySection[selectedGradeInfo.section.id];
      return { userId: r.userId, heading: `Goes to ${r.name}`, reason: r.reason };
    }
    return {
      userId: null,
      heading: "Goes to the next officer",
      reason: "Choose a grade to see who",
    };
  }, [matchDecision, selectedGradeInfo, meta]);

  const startsContacted = channel !== "email";
  const nextStepDue = meta?.nextStepDue[channel];
  const nextStepDueIso =
    previewOwner.userId === meta?.viewerId ? nextStepDue?.yours : nextStepDue?.someoneElses;
  const strongUnresolvedMatch =
    matches.some((m) => m.strength === "strong") &&
    matchDecision.kind === "undecided";

  async function submitEnquiry(addAnotherChild: boolean) {
    setError(null);
    setSavedNotice(null);
    setOfflineNotice(null);

    if (!normalisedPhone) {
      setError("Enter a valid Kenyan phone number (for example 0700 000 318).");
      return;
    }
    if (!guardianName.trim()) {
      setError("Enter the parent or guardian's name.");
      return;
    }
    if (!childName.trim()) {
      setError("Enter the child's name.");
      return;
    }
    if (!gradeId) {
      setError("Choose a grade wanted before saving.");
      return;
    }
    if (!intakeId) {
      setError("Choose an intake.");
      return;
    }
    if (!admissionsConsent) {
      setError(
        "Read the consent statement aloud and tick that the parent agreed to be contacted."
      );
      return;
    }
    if (strongUnresolvedMatch) {
      setError(
        "A possible matching family was found. Choose Same family or Different family before saving."
      );
      return;
    }

    const clientSubmissionId =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `sub-${Date.now()}`;

    const payload = {
      channel,
      phone: normalisedPhone,
      guardianName: guardianName.trim(),
      guardianEmail: guardianEmail.trim() || undefined,
      estate: estate.trim() || undefined,
      childName: childName.trim(),
      gradeId,
      intakeId,
      notes: notes.trim() || undefined,
      whoTookCall: channel === "telephone" ? whoTookCall.trim() || undefined : undefined,
      sourceId: channel === "open_day" ? sourceId || undefined : undefined,
      referralCode: channel === "referral" ? referralCode.trim() || undefined : undefined,
      otherChannelName:
        channel === "other_manual" ? otherChannelName : undefined,
      admissionsServiceConsent: true as const,
      marketingConsent,
      attachToFamilyId:
        matchDecision.kind === "same" ? matchDecision.match.familyId : null,
      clientSubmissionId,
    };

    // Offline fallback (reception tablet or temporary outage)
    if (!navigator.onLine) {
      const next = [
        ...readOfflineQueue(),
        {
          clientSubmissionId,
          queuedAt: new Date().toISOString(),
          payload,
          label: `${childName.trim()} (${guardianName.trim()})`,
        },
      ];
      writeOfflineQueue(next);
      setOfflineQueue(next);
      setOfflineNotice("Saved here, will send when back online.");
      setChildName("");
      if (!addAnotherChild) {
        setPhone("");
        setGuardianName("");
        setGuardianEmail("");
        setEstate("");
        setNotes("");
        setAdmissionsConsent(false);
        setMarketingConsent(false);
      }
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/enquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(
          data.error ?? "Could not save this enquiry. Your entries are kept — try again."
        );
        return;
      }

      const saved = data.enquiry;
      setSavedNotice({
        reference: saved.reference,
        familyId: saved.familyId,
        applicationId: saved.applicationId,
        familyDisplayName: saved.familyDisplayName,
        ownerName: saved.ownerName,
        stage: saved.stage === "contacted" ? "Contacted" : "New",
        referralCodeStatus: saved.referralCodeStatus ?? null,
      });
      onSaved?.();

      if (addAnotherChild) {
        // Keep family/guardian/channel prefilled and attach the next child to this family
        setChildName("");
        setGradeId("");
        setNotes("");
        setMatchDecision({
          kind: "same",
          match: {
            familyId: saved.familyId,
            strength: "strong",
            reason: "Just saved.",
            ownerId: saved.ownerId,
            ownerName: saved.ownerName,
            ownerStatus: "active",
            resolvedOwnerId: saved.ownerId,
            resolvedOwnerName: saved.ownerName,
            resolvedOwnerReason: "They already look after this family",
            redactedForFrontOffice: false,
            displayName: saved.familyDisplayName,
            guardianSummary: guardianName.trim(),
            childrenSummary: [],
          },
        });
      } else {
        setPhone("");
        setGuardianName("");
        setGuardianEmail("");
        setEstate("");
        setChildName("");
        setGradeId("");
        setNotes("");
        setWhoTookCall("");
        setReferralCode("");
        setAdmissionsConsent(false);
        setMarketingConsent(false);
        setMatches([]);
        setMatchDecision({ kind: "undecided" });
      }
    } catch {
      // Network failure during submit: save locally on reception mode or keep form intact
      if (receptionMode) {
        const next = [
          ...readOfflineQueue(),
          {
            clientSubmissionId,
            queuedAt: new Date().toISOString(),
            payload,
            label: `${childName.trim()} (${guardianName.trim()})`,
          },
        ];
        writeOfflineQueue(next);
        setOfflineQueue(next);
        setOfflineNotice("Saved here, will send when back online.");
        setChildName("");
      } else {
        setError(
          "Could not reach the server. Everything you typed is still here — check your connection and try again."
        );
      }
    } finally {
      setSaving(false);
    }
  }

  const primaryButtonLabel =
    matchDecision.kind === "same" && matchDecision.match.displayName
      ? `Save to the ${matchDecision.match.displayName}`
      : matchDecision.kind === "same"
        ? "Save to this family"
        : "Save enquiry";

  return (
    <div className={`flex flex-col gap-5 ${embedded ? "w-full" : "max-w-[1180px]"}`}>
      {/* Page header */}
      {!embedded && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-[26px] sm:text-[28px] leading-[34px] tracking-[-0.02em] font-semibold text-[#1D1D1F] m-0">
              New enquiry
            </h1>
            <p className="text-[13px] text-[#777777] mt-1 mb-0">
              For calls, visits and anything that did not arrive by itself. Website and QR code forms come in on their own.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {!isOnline ? (
              <StatusPill tone="due_soon" label="Offline — saving on this device" />
            ) : (
              receptionMode && <StatusPill tone="done" label="Online" />
            )}

            {offlineQueue.length > 0 && isOnline && (
              <Button
                type="button"
                variant="secondary"
                disabled={syncing}
                onClick={syncOfflineQueue}
              >
                <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
                Sync {offlineQueue.length} saved
              </Button>
            )}

            {!receptionMode && (
              <Link
                href="/reception"
                className="inline-flex items-center gap-2 min-h-[44px] px-3.5 rounded-[8px] border border-[#E8E8ED] bg-white text-[13px] font-medium text-[#1D1D1F] no-underline hover:bg-[#F5F5F7]"
              >
                <Tablet className="w-4 h-4 text-[#2457C5]" aria-hidden="true" />
                Reception tablet
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Notices */}
      {metaError && (
        <div role="alert" className="px-4 py-3 rounded-[10px] bg-[#FDECEA] text-[#C4251D] text-[13px]">
          {metaError}
        </div>
      )}

      {error && (
        <div role="alert" className="px-4 py-3 rounded-[10px] bg-[#FDECEA] text-[#C4251D] text-[13px]">
          {error}
        </div>
      )}

      {offlineNotice && (
        <div className="px-4 py-3 rounded-[10px] bg-[#EDF2FC] text-[#2457C5] text-[13px] flex items-center gap-2">
          {isOnline ? <Wifi className="w-4 h-4 shrink-0" /> : <WifiOff className="w-4 h-4 shrink-0" />}
          <span>{offlineNotice}</span>
        </div>
      )}

      {savedNotice && (
        <div className="px-4 py-3.5 rounded-[12px] border border-[#B7DEC7] bg-[#E6F4EC] text-[#17613F] text-[13px] flex flex-wrap items-center justify-between gap-3">
          <span>
            Saved <strong>{savedNotice.reference}</strong> under{" "}
            <strong>{savedNotice.familyDisplayName}</strong> ({savedNotice.stage}, owner:{" "}
            {savedNotice.ownerName}).
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/families/${savedNotice.familyId}`}
              className="inline-flex items-center min-h-[36px] px-3 rounded-[10px] border border-[#B7DEC7] bg-white text-[12.5px] font-medium text-[#1D1D1F] no-underline hover:border-[#2457C5] hover:text-[#2457C5]"
            >
              Open family
            </Link>
            {savedNotice.applicationId && !receptionMode && (
              <ConvertToApplicationButton
                applicationId={savedNotice.applicationId}
                label="Turn into Application"
                variant="primary"
                size="sm"
              />
            )}
          </div>
        </div>
      )}
      {(savedNotice?.referralCodeStatus === "unknown" ||
        savedNotice?.referralCodeStatus === "own") && (
        <div
          role="alert"
          className="px-4 py-3 rounded-[10px] bg-[#EDF2FC] text-[#2457C5] text-[13px]"
        >
          {savedNotice.referralCodeStatus === "unknown"
            ? "PREMIUM EDUCATIONAL INSTITUTION CRM does not know this referral code, so no parent was credited. The code is kept on the record. Check it with the parent."
            : "This is the parent's own referral code, so no one was credited."}
        </div>
      )}

      {metaLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-8 flex flex-col gap-4">
            <Skeleton className="h-11 w-full" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
            <Skeleton className="h-28 w-full" />
          </Card>
          <Card className="lg:col-span-4">
            <Skeleton className="h-36 w-full" />
          </Card>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT: Main enquiry form */}
          <Card className="lg:col-span-8 !p-5 md:!p-6">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitEnquiry(false);
              }}
              className="flex flex-col gap-[22px]"
            >
              {/* Channel selector */}
              <fieldset className="border-0 m-0 p-0">
                <legend className="p-0 text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-2">
                  How did they reach us?
                </legend>
                <div className="flex flex-wrap gap-2">
                  {CHANNELS.map((ch) => {
                    const active = channel === ch.key;
                    return (
                      <button
                        key={ch.key}
                        type="button"
                        onClick={() => setChannel(ch.key)}
                        aria-pressed={active}
                        className={`min-h-[48px] px-4 rounded-[8px] text-[14px] font-medium border cursor-pointer transition-colors ${
                          active
                            ? "bg-[#2457C5] text-white border-[#2457C5]"
                            : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#EDF2FC]"
                        }`}
                      >
                        {ch.label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {/* Phone & Guardian */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-[18px]">
                <div>
                  <label
                    htmlFor="enq-phone"
                    className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                  >
                    Phone number
                  </label>
                  <Input
                    id="enq-phone"
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0700 000 318"
                  />
                  <div className="text-[12px] leading-[18px] text-[#777777] mt-1 min-h-[18px]">
                    {normalisedPhone
                      ? `Saved as ${formatPhoneDisplay(normalisedPhone)}`
                      : phone.trim()
                        ? "Enter a 10-digit Kenyan number (07... or +254...)"
                        : "Stored as +254 and nine digits"}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="enq-guardian"
                    className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                  >
                    Parent or guardian
                  </label>
                  <Input
                    id="enq-guardian"
                    required
                    value={guardianName}
                    onChange={(e) => setGuardianName(e.target.value)}
                    placeholder="e.g. Lydia Barasa"
                  />
                </div>
              </div>

              {/* Child's name & Grade wanted */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-[18px]">
                <div>
                  <label
                    htmlFor="enq-child"
                    className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                  >
                    Child&apos;s name
                  </label>
                  <Input
                    id="enq-child"
                    required
                    value={childName}
                    onChange={(e) => setChildName(e.target.value)}
                    placeholder="e.g. Zuri Barasa"
                  />
                </div>

                <div>
                  <label
                    htmlFor="enq-grade"
                    className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                  >
                    Grade wanted
                  </label>
                  <Select
                    id="enq-grade"
                    required
                    value={gradeId}
                    onChange={(e) => {
                      const nextGradeId = e.target.value;
                      setGradeId(nextGradeId);
                      if (meta) {
                        const found = meta.sections
                          .flatMap((s) => s.grades)
                          .find((g) => g.id === nextGradeId);
                        const isCam = (found?.name ?? "").toLowerCase().startsWith("cambridge");
                        const picked = pickCurrentDefaultIntake(
                          meta.intakes.map((i) => ({
                            id: i.id,
                            name: i.name,
                            curriculum: i.curriculum ?? "cbc",
                            year: i.year ?? 2027,
                            term: i.term,
                            isDefault: i.isDefault,
                          })),
                          new Date(),
                          isCam ? "cambridge" : "cbc"
                        );
                        if (picked) setIntakeId(picked.id);
                      }
                    }}
                  >
                    <option value="">Choose a grade</option>
                    {meta?.sections.map((sec) => {
                      const cambridge = sec.grades.filter((g) =>
                        g.name.toLowerCase().startsWith("cambridge")
                      );
                      const standard = sec.grades.filter(
                        (g) => !g.name.toLowerCase().startsWith("cambridge")
                      );
                      return (
                        <React.Fragment key={sec.id}>
                          <optgroup label={sec.name}>
                            {standard.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </optgroup>
                          {cambridge.length > 0 && (
                            <optgroup label="Cambridge (British International) — Year 1 to Year 6">
                              {cambridge.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </Select>
                  {gradeId && selectedCapacity && selectedIntake && (
                    <div className="text-[12px] leading-[18px] text-[#777777] mt-1">
                      {selectedCapacity.left} of {selectedCapacity.places} places left for Term{" "}
                      {selectedIntake.term}
                    </div>
                  )}
                </div>
              </div>

              {/* Intake & Dynamic channel field */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-[18px]">
                <div>
                  <label
                    htmlFor="enq-intake"
                    className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                  >
                    Intake
                  </label>
                  <Select
                    id="enq-intake"
                    required
                    value={intakeId}
                    onChange={(e) => setIntakeId(e.target.value)}
                  >
                    {meta?.intakes.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </Select>
                </div>

                <div>
                  {channel === "telephone" && (
                    <>
                      <label
                        htmlFor="enq-who"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Who took the call?{" "}
                        <span className="text-[#777777] font-normal">optional</span>
                      </label>
                      <Input
                        id="enq-who"
                        value={whoTookCall}
                        onChange={(e) => setWhoTookCall(e.target.value)}
                        placeholder="Name of the person"
                      />
                    </>
                  )}

                  {channel === "walk_in" && (
                    <>
                      <label
                        htmlFor="enq-estate"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Estate{" "}
                        <span className="text-[#777777] font-normal">optional</span>
                      </label>
                      <Input
                        id="enq-estate"
                        value={estate}
                        onChange={(e) => setEstate(e.target.value)}
                        placeholder="e.g. Kilimani"
                      />
                    </>
                  )}

                  {channel === "open_day" && (
                    <>
                      <label
                        htmlFor="enq-event"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Which event?
                      </label>
                      <Select
                        id="enq-event"
                        value={sourceId}
                        onChange={(e) => setSourceId(e.target.value)}
                      >
                        <option value="">General open day</option>
                        {meta?.eventSources.map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.name}
                          </option>
                        ))}
                      </Select>
                    </>
                  )}

                  {channel === "referral" && (
                    <>
                      <label
                        htmlFor="enq-ref"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Parent referral code{" "}
                        <span className="text-[#777777] font-normal">optional</span>
                      </label>
                      <Input
                        id="enq-ref"
                        value={referralCode}
                        onChange={(e) => setReferralCode(e.target.value)}
                        placeholder="e.g. K7M3PQ"
                      />
                    </>
                  )}

                  {channel === "email" && (
                    <>
                      <label
                        htmlFor="enq-email"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Parent email
                      </label>
                      <Input
                        id="enq-email"
                        type="email"
                        value={guardianEmail}
                        onChange={(e) => setGuardianEmail(e.target.value)}
                        placeholder="parent@example.com"
                      />
                    </>
                  )}

                  {channel === "other_manual" && (
                    <>
                      <label
                        htmlFor="enq-other"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Which channel?
                      </label>
                      <Select
                        id="enq-other"
                        value={otherChannelName}
                        onChange={(e) => setOtherChannelName(e.target.value)}
                      >
                        {OTHER_CHANNELS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </Select>
                    </>
                  )}
                </div>
              </div>

              {/* Optional Estate + Email row when not already shown */}
              {channel !== "walk_in" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-[18px]">
                  <div>
                    <label
                      htmlFor="enq-estate-opt"
                      className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                    >
                      Estate{" "}
                      <span className="text-[#777777] font-normal">optional</span>
                    </label>
                    <Input
                      id="enq-estate-opt"
                      value={estate}
                      onChange={(e) => setEstate(e.target.value)}
                      placeholder="e.g. Kilimani, Karen, South C"
                    />
                  </div>
                  {channel !== "email" && (
                    <div>
                      <label
                        htmlFor="enq-email-opt"
                        className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                      >
                        Email{" "}
                        <span className="text-[#777777] font-normal">optional</span>
                      </label>
                      <Input
                        id="enq-email-opt"
                        type="email"
                        value={guardianEmail}
                        onChange={(e) => setGuardianEmail(e.target.value)}
                        placeholder="parent@example.com"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* What did they ask? */}
              <div>
                <label
                  htmlFor="enq-notes"
                  className="block text-[14px] leading-[20px] font-medium text-[#1D1D1F] mb-1.5"
                >
                  What did they ask?
                </label>
                <textarea
                  id="enq-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Does PP2 have places for Term 2? Wants the fee structure."
                  className="w-full px-3.5 py-3 rounded-[10px] border border-[#D2D2DA] bg-white text-[15px] leading-[24px] text-[#1D1D1F] placeholder:text-[#777777]/70 resize-y"
                />
              </div>

              {/* Consent box — legend floated inside padding as in new-enquiry.html */}
              <fieldset className="border-0 m-0 p-4 rounded-[10px] bg-[#F5F5F7]">
                <legend className="float-left p-0 text-[14px] leading-[20px] font-semibold text-[#1D1D1F]">
                  Read this to the parent
                </legend>
                <p className="clear-both text-[14px] leading-[22px] text-[#1D1D1F] pt-1 mb-2">
                  &ldquo;{meta?.consentWording.admissionsText}&rdquo;
                </p>

                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-3 min-h-[44px] text-[14px] leading-[20px] text-[#1D1D1F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={admissionsConsent}
                      onChange={(e) => setAdmissionsConsent(e.target.checked)}
                      className="w-[22px] h-[22px] accent-[#2457C5] shrink-0"
                    />
                    <span>They agreed to be contacted about this enquiry</span>
                  </label>

                  <label className="flex items-center gap-3 min-h-[44px] text-[14px] leading-[20px] text-[#1D1D1F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={marketingConsent}
                      onChange={(e) => setMarketingConsent(e.target.checked)}
                      className="w-[22px] h-[22px] accent-[#2457C5] shrink-0"
                    />
                    <span>They also want school news and event invitations</span>
                  </label>
                </div>
              </fieldset>

              {/* Actions */}
              <div className="flex flex-wrap gap-3 pt-1">
                <Button type="submit" disabled={saving}>
                  <Check className="w-4 h-4" aria-hidden="true" />
                  {saving ? "Saving..." : primaryButtonLabel}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => submitEnquiry(true)}
                >
                  Save and add another child
                </Button>
              </div>
            </form>
          </Card>

          {/* RIGHT: Possible match + When you save */}
          <div className="lg:col-span-4 flex flex-col gap-5">
            {(matchLoading || matches.length > 0) && (
              <section
                aria-live="polite"
                className="bg-white border-2 border-[#2457C5] rounded-[12px] p-5"
              >
                <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
                  We may already know this family
                </h2>

                {matchLoading ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-20 w-full" />
                  </div>
                ) : (
                  <div className="mt-1 flex flex-col gap-4">
                    {matches.map((m) => {
                      const isPicked =
                        matchDecision.kind === "same" &&
                        matchDecision.match.familyId === m.familyId;
                      return (
                        <div key={m.familyId} className="flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] leading-[20px] text-[#777777]">
                              {m.reason}
                            </span>
                            {m.strength === "weak" && (
                              <StatusPill
                                tone="due_soon"
                                label="Weak match"
                                showIcon={false}
                              />
                            )}
                          </div>

                          <div className="p-3.5 rounded-[10px] bg-[#EDF2FC] text-[13px] leading-[21px] text-[#1D1D1F]">
                            {m.redactedForFrontOffice ? (
                              <>
                                <div className="text-[15px] font-semibold text-[#1D1D1F]">
                                  Existing family on file
                                </div>
                                <div className="mt-0.5">
                                  Owner: {m.ownerName}
                                  {m.ownerStatus === "deactivated" ? " (deactivated)" : ""}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-[15px] font-semibold text-[#1D1D1F]">
                                  {m.displayName}
                                </div>
                                {m.guardianSummary && (
                                  <div>{m.guardianSummary}</div>
                                )}
                                {m.childrenSummary.map((line, i) => (
                                  <div key={i}>{line}</div>
                                ))}
                                <div>
                                  Owner: {m.ownerName}
                                  {m.ownerStatus === "deactivated" ? " (deactivated)" : ""}
                                </div>
                              </>
                            )}
                          </div>

                          <div
                            role="group"
                            aria-label="Is this the same family?"
                            className="flex flex-col gap-2"
                          >
                            <Button
                              type="button"
                              aria-pressed={isPicked}
                              variant={isPicked ? "primary" : "secondary"}
                              onClick={() =>
                                setMatchDecision({ kind: "same", match: m })
                              }
                            >
                              {isPicked && <Check className="w-4 h-4" />}
                              {childName.trim()
                                ? `Same family, add ${childName.trim()} to it`
                                : "Same family"}
                            </Button>
                            <Button
                              type="button"
                              aria-pressed={matchDecision.kind === "different"}
                              variant={
                                matchDecision.kind === "different"
                                  ? "primary"
                                  : "secondary"
                              }
                              onClick={() =>
                                setMatchDecision({ kind: "different" })
                              }
                            >
                              {matchDecision.kind === "different" && (
                                <Check className="w-4 h-4" />
                              )}
                              Different family
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            <Card>
              <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0 mb-3">
                When you save
              </h2>

              <div className="flex flex-col divide-y divide-[#E8E8ED]">
                <div className="py-3 first:pt-0">
                  <div className="text-[13px] font-semibold text-[#1D1D1F]">
                    {previewOwner.heading}
                  </div>
                  <div className="text-[13px] text-[#777777]">
                    {previewOwner.reason}
                  </div>
                </div>

                <div className="py-3">
                  <div className="text-[13px] font-semibold text-[#1D1D1F]">
                    Starts at {startsContacted ? "Contacted" : "New"}
                  </div>
                  <div className="text-[13px] text-[#777777]">
                    {startsContacted
                      ? "You have already spoken to them"
                      : "Response clock starts on save"}
                  </div>
                </div>

                <div className="py-3 last:pb-0">
                  <div className="text-[13px] font-semibold text-[#1D1D1F]">
                    Next step is a {channel === "email" ? "reply" : "call"} on{" "}
                    {nextStepDueIso
                      ? formatWeekdayDateNairobi(nextStepDueIso)
                      : "the next working day"}
                  </div>
                  <div className="text-[13px] text-[#777777]">
                    Change it after saving
                  </div>
                </div>
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
