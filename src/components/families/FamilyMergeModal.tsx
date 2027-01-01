"use client";

import React, { useEffect, useState } from "react";
import { Button, Card, Input, StatusPill } from "@/components/ui/primitives";
import { formatPhoneDisplay } from "@/lib/format";

interface SideSummary {
  id: string;
  displayName: string;
  estate: string | null;
  ownerName: string;
  masked?: boolean;
  anyOptedOut: boolean;
  activityCount: number;
  openTasksCount: number;
  guardians: Array<{
    id: string;
    name: string;
    relationship: string;
    phonePrimary: string | null;
    email: string | null;
    optedOutAll: boolean;
  }>;
  children: Array<{
    id: string;
    name: string;
    dateOfBirth: string | null;
    currentSchool: string | null;
  }>;
  applications: Array<{
    id: string;
    reference: string;
    childId: string;
    childName: string;
    gradeName: string;
    intakeId: string | null;
    intakeName: string;
    stage: string;
    firstSourceLabel: string;
  }>;
}

interface MergePreviewData {
  source: SideSummary;
  target: SideSummary;
  canExecuteMerge: boolean;
  hasPendingRequest?: boolean;
  likelyGuardianMatches: Array<{
    sourceGuardianId: string;
    targetGuardianId: string;
    reason: string;
  }>;
  likelyChildMatches: Array<{
    sourceChildId: string;
    targetChildId: string;
    reason: string;
    sameIntakeConflicts: Array<{
      intakeId: string;
      intakeName: string;
      sourceApplication: { id: string; reference: string; stage: string; gradeName: string };
      targetApplication: { id: string; reference: string; stage: string; gradeName: string };
    }>;
  }>;
}

export function FamilyMergeModal({
  sourceFamilyId,
  targetFamilyId,
  mergeRequestId,
  onClose,
  onMerged,
  onRequested,
}: {
  sourceFamilyId: string;
  targetFamilyId: string;
  mergeRequestId?: string;
  onClose: () => void;
  onMerged: (survivingFamilyId: string) => void;
  onRequested: () => void;
}) {
  const [srcId, setSrcId] = useState(sourceFamilyId);
  const [tgtId, setTgtId] = useState(targetFamilyId);
  const [preview, setPreview] = useState<MergePreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Explicit human choices (never pre-checked!)
  const [checkedGuardians, setCheckedGuardians] = useState<Record<string, boolean>>({});
  const [checkedChildren, setCheckedChildren] = useState<Record<string, boolean>>({});
  const [keepAppByKey, setKeepAppByKey] = useState<Record<string, string>>({});
  const [requestReason, setRequestReason] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setCheckedGuardians({});
    setCheckedChildren({});
    setKeepAppByKey({});

    fetch(
      `/api/families/merges/preview?sourceFamilyId=${encodeURIComponent(srcId)}&targetFamilyId=${encodeURIComponent(tgtId)}`
    )
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Could not load merge comparison.");
        if (active) setPreview(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Could not load comparison.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [srcId, tgtId]);

  const handleSwap = () => {
    setSrcId(tgtId);
    setTgtId(srcId);
  };

  const handleExecuteMerge = async () => {
    if (!preview) return;
    setError("");

    const combineGuardians = preview.likelyGuardianMatches
      .filter((m) => checkedGuardians[`${m.sourceGuardianId}:${m.targetGuardianId}`])
      .map((m) => ({
        sourceGuardianId: m.sourceGuardianId,
        targetGuardianId: m.targetGuardianId,
      }));

    const combineChildren = [];
    for (const m of preview.likelyChildMatches) {
      const pairKey = `${m.sourceChildId}:${m.targetChildId}`;
      if (!checkedChildren[pairKey]) continue;

      const keepApplicationByIntake: Record<string, string> = {};
      for (const c of m.sameIntakeConflicts) {
        const chosen = keepAppByKey[`${pairKey}:${c.intakeId}`];
        if (!chosen) {
          setError(
            `Choose which application stays active for ${c.intakeName} before merging.`
          );
          return;
        }
        keepApplicationByIntake[c.intakeId] = chosen;
      }

      combineChildren.push({
        sourceChildId: m.sourceChildId,
        targetChildId: m.targetChildId,
        keepApplicationByIntake,
      });
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/families/merges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceFamilyId: preview.source.id,
          targetFamilyId: preview.target.id,
          mergeRequestId,
          combineGuardians,
          combineChildren,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not merge families.");
        return;
      }
      onMerged(preview.target.id);
    } catch {
      setError("Network error while merging.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestMerge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preview) return;
    if (requestReason.trim().length < 3) {
      setError("Enter a short reason for requesting this merge.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/families/merges/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceFamilyId: preview.source.id,
          targetFamilyId: preview.target.id,
          reason: requestReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not submit merge request.");
        return;
      }
      onRequested();
    } catch {
      setError("Network error while submitting merge request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card className="!p-5 md:!p-6 border-[#7720E9]">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-[17px] leading-[24px] font-semibold text-[#1D1D1F] m-0">
            Compare families side by side
          </h2>
          <p className="text-[13px] text-[#777777] m-0 mt-0.5">
            Nothing is combined automatically. Every merge can be undone for 30 days.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {preview?.canExecuteMerge && (
            <Button type="button" variant="secondary" onClick={handleSwap}>
              Swap surviving family
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-[8px] border border-[#C4251D] bg-[#FDECEA] px-3.5 py-2.5 text-[13px] text-[#C4251D]">
          {error}
        </div>
      )}

      {loading || !preview ? (
        <p className="text-[13px] text-[#777777]">Loading comparison...</p>
      ) : (
        <div className="flex flex-col gap-5">
          {/* Side-by-side summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[
              { role: "Will be merged into the other", fam: preview.source, accent: "border-[#D2D2DA]" },
              { role: "Surviving family (kept active)", fam: preview.target, accent: "border-[#7720E9] bg-[#F5F5F7]/50" },
            ].map(({ role, fam, accent }) => (
              <div key={fam.id} className={`rounded-[10px] border p-4 ${accent}`}>
                <div className="text-[12px] font-semibold uppercase tracking-wide text-[#7720E9]">
                  {role}
                </div>
                <div className="text-[16px] font-semibold text-[#1D1D1F] mt-1">
                  {fam.displayName}
                </div>
                <div className="text-[12px] text-[#777777] mt-0.5">
                  Owner: {fam.ownerName}
                  {!fam.masked && (
                    <>
                      {" "}
                      · {fam.activityCount} history entries · {fam.openTasksCount} open next step(s)
                    </>
                  )}
                </div>
                {fam.masked ? (
                  <p className="text-[12px] text-[#777777] mt-3 mb-0">
                    This family is assigned to another officer. Personal details are hidden; Head of
                    Admissions will compare both records before merging.
                  </p>
                ) : (
                  <>
                    {fam.anyOptedOut && (
                      <div className="mt-2">
                        <StatusPill tone="overdue" label="Stop-all active (preserved after merge)" />
                      </div>
                    )}

                    <div className="mt-3 pt-3 border-t border-[#E8E8ED]">
                      <div className="text-[12px] font-semibold text-[#777777] mb-1">Guardians</div>
                      {fam.guardians.map((g) => (
                        <div key={g.id} className="text-[13px] text-[#1D1D1F]">
                          <strong>{g.name}</strong> ({g.relationship}) · {formatPhoneDisplay(g.phonePrimary)}
                          {g.email ? ` · ${g.email}` : ""}
                        </div>
                      ))}
                    </div>

                    <div className="mt-3 pt-3 border-t border-[#E8E8ED]">
                      <div className="text-[12px] font-semibold text-[#777777] mb-1">
                        Children &amp; applications
                      </div>
                      {fam.applications.map((a) => (
                        <div key={a.id} className="text-[13px] text-[#1D1D1F]">
                          <strong>{a.childName}</strong> — {a.gradeName}, {a.intakeName} ({a.reference}, {a.stage})
                          <div className="text-[12px] text-[#777777]">First source: {a.firstSourceLabel}</div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>

          {/* Likely guardian matches (Super Admin / HoA only) */}
          {preview.canExecuteMerge && preview.likelyGuardianMatches.length > 0 && (
            <div className="rounded-[10px] border border-[#E8E8ED] p-4">
              <h3 className="text-[14px] font-semibold text-[#1D1D1F] m-0 mb-2">
                Same parent may appear in both families
              </h3>
              <p className="text-[12px] text-[#777777] mt-0 mb-3">
                Tick only the pairs you confirm are the same person. All consent ledger entries are kept.
              </p>
              <div className="flex flex-col gap-2">
                {preview.likelyGuardianMatches.map((m) => {
                  const key = `${m.sourceGuardianId}:${m.targetGuardianId}`;
                  const sg = preview.source.guardians.find((g) => g.id === m.sourceGuardianId);
                  const tg = preview.target.guardians.find((g) => g.id === m.targetGuardianId);
                  if (!sg || !tg) return null;
                  return (
                    <label
                      key={key}
                      className="flex items-start gap-2.5 text-[13px] cursor-pointer py-1"
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 w-4 h-4 accent-[#7720E9]"
                        checked={Boolean(checkedGuardians[key])}
                        onChange={(e) =>
                          setCheckedGuardians((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                      />
                      <span>
                        Combine <strong>{sg.name}</strong> ({formatPhoneDisplay(sg.phonePrimary)}) into{" "}
                        <strong>{tg.name}</strong> ({formatPhoneDisplay(tg.phonePrimary)}) —{" "}
                        <span className="text-[#777777]">{m.reason}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Likely child matches + same-intake conflict resolution */}
          {preview.canExecuteMerge && preview.likelyChildMatches.length > 0 && (
            <div className="rounded-[10px] border border-[#E8E8ED] p-4">
              <h3 className="text-[14px] font-semibold text-[#1D1D1F] m-0 mb-2">
                Same child may appear in both families
              </h3>
              <p className="text-[12px] text-[#777777] mt-0 mb-3">
                Tick only the pairs you confirm are the same child.
              </p>
              <div className="flex flex-col gap-3">
                {preview.likelyChildMatches.map((m) => {
                  const key = `${m.sourceChildId}:${m.targetChildId}`;
                  const sc = preview.source.children.find((c) => c.id === m.sourceChildId);
                  const tc = preview.target.children.find((c) => c.id === m.targetChildId);
                  if (!sc || !tc) return null;
                  const isChecked = Boolean(checkedChildren[key]);
                  return (
                    <div key={key} className="rounded-[8px] border border-[#E8E8ED] p-3">
                      <label className="flex items-start gap-2.5 text-[13px] cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-0.5 w-4 h-4 accent-[#7720E9]"
                          checked={isChecked}
                          onChange={(e) =>
                            setCheckedChildren((prev) => ({ ...prev, [key]: e.target.checked }))
                          }
                        />
                        <span>
                          Combine child <strong>{sc.name}</strong> into <strong>{tc.name}</strong> —{" "}
                          <span className="text-[#777777]">{m.reason}</span>
                        </span>
                      </label>

                      {isChecked && m.sameIntakeConflicts.length > 0 && (
                        <div className="mt-3 pl-6 flex flex-col gap-2">
                          {m.sameIntakeConflicts.map((c) => {
                            const conflictKey = `${key}:${c.intakeId}`;
                            return (
                              <div
                                key={conflictKey}
                                className="rounded-[8px] bg-[#EDF2FC] border border-[#C7D7F5] p-3 text-[13px]"
                              >
                                <div className="font-semibold text-[#2457C5] mb-1.5">
                                  Two applications for {c.intakeName} — choose which stays active (the other is kept in history):
                                </div>
                                <div className="flex flex-col gap-1.5">
                                  {[c.targetApplication, c.sourceApplication].map((appOpt) => (
                                    <label
                                      key={appOpt.id}
                                      className="flex items-center gap-2 cursor-pointer"
                                    >
                                      <input
                                        type="radio"
                                        name={conflictKey}
                                        checked={keepAppByKey[conflictKey] === appOpt.id}
                                        onChange={() =>
                                          setKeepAppByKey((prev) => ({
                                            ...prev,
                                            [conflictKey]: appOpt.id,
                                          }))
                                        }
                                      />
                                      <span>
                                        Keep <strong>{appOpt.reference}</strong> ({appOpt.gradeName}, stage: {appOpt.stage})
                                      </span>
                                    </label>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Action footer */}
          {preview.canExecuteMerge ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" disabled={submitting} onClick={handleExecuteMerge}>
                {submitting ? "Merging..." : `Confirm & merge into ${preview.target.displayName}`}
              </Button>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
            </div>
          ) : preview.hasPendingRequest ? (
            <div className="rounded-[8px] border border-[#C7D7F5] bg-[#EDF2FC] px-3.5 py-2.5 text-[13px] text-[#2457C5]">
              A merge request for these two families is already pending review by Head of Admissions.
            </div>
          ) : (
            <form onSubmit={handleRequestMerge} className="flex flex-col gap-3">
              <div>
                <label
                  htmlFor="merge-request-reason"
                  className="block text-[14px] font-medium text-[#1D1D1F] mb-1.5"
                >
                  Why should these two families be merged?
                </label>
                <Input
                  id="merge-request-reason"
                  required
                  value={requestReason}
                  onChange={(e) => setRequestReason(e.target.value)}
                  placeholder="e.g. Same mother phoned in and submitted the website form"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Sending request..." : "Request merge for Head of Admissions"}
                </Button>
                <Button type="button" variant="secondary" onClick={onClose}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Card>
  );
}
