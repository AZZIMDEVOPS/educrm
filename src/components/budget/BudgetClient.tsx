"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  PieChart,
  Plus,
  Trash2,
  TrendingUp,
  Wallet,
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
import {
  ALL_BUDGET_TERMS,
  ALL_DEPARTMENTS,
  type BudgetDepartment,
  type BudgetItemStatus,
  type BudgetPermissions,
  type BudgetTermLabel,
  type BudgetWorkspaceData,
} from "@/lib/budget-constants";

function formatKes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

export function BudgetClient({
  initialData,
  permissions,
  dualCalendarLabel,
}: {
  initialData: BudgetWorkspaceData;
  permissions: BudgetPermissions;
  dualCalendarLabel: string;
}) {
  const [data, setData] = useState<BudgetWorkspaceData>(initialData);
  const [termFilter, setTermFilter] = useState<string>("all");
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add item state (for data-input roles only)
  const [department, setDepartment] = useState<BudgetDepartment>(
    permissions.allowedDepartments[0] ?? "Admissions & Enrolment"
  );
  const [termLabel, setTermLabel] = useState<BudgetTermLabel>("CBC Term 1, 2027");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [allocatedKes, setAllocatedKes] = useState("");
  const [spentKes, setSpentKes] = useState("0");

  // Inline spend drafts
  const [spendDrafts, setSpendDrafts] = useState<Record<string, string>>({});

  const filteredItems = useMemo(
    () =>
      data.items.filter((item) => {
        if (termFilter !== "all" && item.termLabel !== termFilter) return false;
        if (deptFilter !== "all" && item.department !== deptFilter) return false;
        return true;
      }),
    [data.items, termFilter, deptFilter]
  );

  const totals = useMemo(() => {
    const allocated = filteredItems.reduce((s, i) => s + i.allocatedKes, 0);
    const spent = filteredItems.reduce((s, i) => s + i.spentKes, 0);
    const balance = allocated - spent;
    const utilisation = allocated > 0 ? Math.round((spent / allocated) * 100) : 0;
    return { allocated, spent, balance, utilisation };
  }, [filteredItems]);

  const byDepartment = useMemo(() => {
    const deptsToShow =
      permissions.canCreate && !permissions.canApprove
        ? permissions.allowedDepartments
        : ALL_DEPARTMENTS;
    return deptsToShow.map((dept) => {
      const rows = filteredItems.filter((i) => i.department === dept);
      const allocated = rows.reduce((s, i) => s + i.allocatedKes, 0);
      const spent = rows.reduce((s, i) => s + i.spentKes, 0);
      return { dept, count: rows.length, allocated, spent, balance: allocated - spent };
    });
  }, [filteredItems, permissions]);

  async function postBudget(payload: Record<string, unknown>, okMsg?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/budget", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Could not update budget.");
        return false;
      }
      setData(json.data);
      if (okMsg) setNotice(okMsg);
      return true;
    } catch {
      setError("Network error while saving budget.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAddItem(e: React.FormEvent) {
    e.preventDefault();
    const ok = await postBudget(
      {
        action: "add_item",
        department,
        termLabel,
        category,
        description,
        allocatedKes: Number(allocatedKes) || 0,
        spentKes: Number(spentKes) || 0,
      },
      "Budget line item submitted for COO review."
    );
    if (ok) {
      setCategory("");
      setDescription("");
      setAllocatedKes("");
      setSpentKes("0");
    }
  }

  async function commitSpend(id: string, raw: string) {
    const amount = Math.max(0, Math.round(Number(raw) || 0));
    setSpendDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const cur = data.items.find((i) => i.id === id);
    if (!cur || cur.spentKes === amount) return;
    await postBudget({ action: "update_spend", id, spentKes: amount });
  }

  function statusTone(status: BudgetItemStatus) {
    if (status === "Approved") return "done" as const;
    if (status === "Returned") return "overdue" as const;
    return "due_soon" as const;
  }

  return (
    <div className="flex flex-col gap-6 max-w-[1260px] mx-auto">
      <PageHeader
        eyebrow={`Moi Educational Centre · ${dualCalendarLabel}`}
        title="School Budget & Spend"
        subtitle={
          permissions.canApprove
            ? "Executive budget oversight, departmental allocations, variance tracking and COO approval sign-off."
            : permissions.canCreate
              ? "Submit and track your department's term budget allocations across CBC 2027 and Cambridge Academic Year 2026–2027."
              : "Simplified departmental budget and spend overview across CBC 2027 and Cambridge 2026–2027."
        }
        actions={
          <a
            href="/api/budget/export"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-[10px] bg-[#2457C5] text-white text-[13px] font-medium no-underline hover:bg-[#1B469F] hover:text-white transition-colors"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Export Excel (.xlsx)
          </a>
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

      {/* Term & Department Filters */}
      <Card className="!p-4 flex flex-wrap items-center gap-3">
        <select
          aria-label="Filter by term"
          value={termFilter}
          onChange={(e) => setTermFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All terms (CBC 2027 &amp; Cambridge 2026-2027)</option>
          {ALL_BUDGET_TERMS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by department"
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="min-h-[40px] rounded-[10px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] px-3.5 text-[13px] font-medium text-[var(--mec-ink)]"
        >
          <option value="all">All permitted departments</option>
          {permissions.allowedDepartments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </Card>

      {/* Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total allocated"
          value={formatKes(totals.allocated)}
          caption={`${filteredItems.length} budget line item${filteredItems.length === 1 ? "" : "s"}`}
          icon={<Wallet className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
        <MetricCard
          label="Actual spent"
          value={formatKes(totals.spent)}
          caption="Recorded expenditure"
          icon={<TrendingUp className="w-4 h-4" aria-hidden="true" />}
          accent="blue"
        />
        <MetricCard
          label="Remaining balance"
          value={formatKes(totals.balance)}
          caption={totals.balance < 0 ? "Over budget" : "Available balance"}
          valueClassName={
            totals.balance < 0 ? "text-[var(--mec-overdue-fg)]" : "text-[var(--mec-ink)]"
          }
          icon={<CheckCircle2 className="w-4 h-4" aria-hidden="true" />}
          accent={totals.balance < 0 ? "red" : "green"}
        />
        <MetricCard
          label="Utilisation"
          value={`${totals.utilisation}%`}
          caption="Of allocated budget used"
          icon={<PieChart className="w-4 h-4" aria-hidden="true" />}
          accent="purple"
        />
      </div>

      {/* Add Budget Line Item (Operational Input Roles Only: Admissions Liaison, Comms/ICT, HR) */}
      {permissions.canCreate && (
        <Card>
          <CardHeader
            title="Add department budget item"
            subtitle="Choose the applicable CBC 2027 or Cambridge 2026–2027 term and enter allocated / spent figures in KES."
          />
          <form
            onSubmit={handleAddItem}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
          >
            <div>
              <FieldLabel htmlFor="bud-dept" required>
                Department
              </FieldLabel>
              <Select
                id="bud-dept"
                value={department}
                onChange={(e) => {
                  const nextDept = e.target.value as BudgetDepartment;
                  setDepartment(nextDept);
                  if (nextDept === "Cambridge Programme (2026-2027)") {
                    setTermLabel("Cambridge Term 2, 2026-2027");
                  } else if (termLabel.startsWith("Cambridge")) {
                    setTermLabel("CBC Term 1, 2027");
                  }
                }}
              >
                {permissions.allowedDepartments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="bud-term" required>
                Academic term
              </FieldLabel>
              <Select
                id="bud-term"
                value={termLabel}
                onChange={(e) => setTermLabel(e.target.value as BudgetTermLabel)}
              >
                {ALL_BUDGET_TERMS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="bud-cat" required>
                Category
              </FieldLabel>
              <Input
                id="bud-cat"
                required
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. Open Day, Digital Ads, Staff Training"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-1">
              <FieldLabel htmlFor="bud-desc" required>
                Description
              </FieldLabel>
              <Input
                id="bud-desc"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Brief purpose of expenditure"
              />
            </div>

            <div>
              <FieldLabel htmlFor="bud-alloc" required>
                Allocated budget (KES)
              </FieldLabel>
              <Input
                id="bud-alloc"
                type="number"
                min={0}
                required
                value={allocatedKes}
                onChange={(e) => setAllocatedKes(e.target.value)}
                placeholder="e.g. 150000"
              />
            </div>

            <div>
              <FieldLabel htmlFor="bud-spent">Spent so far (KES)</FieldLabel>
              <Input
                id="bud-spent"
                type="number"
                min={0}
                value={spentKes}
                onChange={(e) => setSpentKes(e.target.value)}
                placeholder="0"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-2 border-t border-[var(--mec-line)]">
              <Button type="submit" loading={busy}>
                <Plus className="w-4 h-4" aria-hidden="true" />
                Submit budget item
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Department Summary Strip */}
      <Card>
        <CardHeader
          title="Department summary"
          subtitle="Budget allocation and remaining balance by department."
        />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {byDepartment.map((d) => {
            const pct = d.allocated > 0 ? Math.min(100, Math.round((d.spent / d.allocated) * 100)) : 0;
            return (
              <div
                key={d.dept}
                className="rounded-[12px] border border-[var(--mec-line)] bg-[var(--mec-surface-subtle)] p-4 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-semibold text-[var(--mec-ink)] truncate">
                    {d.dept}
                  </span>
                  <span className="text-[11.5px] text-[var(--mec-muted)] shrink-0">
                    {d.count} item{d.count === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-[var(--mec-purple-tint)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#2457C5]"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[12px] tabular-nums text-[var(--mec-muted)]">
                  <span>Allocated: {formatKes(d.allocated)}</span>
                  <strong className="text-[var(--mec-ink)]">Bal: {formatKes(d.balance)}</strong>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Budget Line Items Table */}
      <Card>
        <CardHeader
          title="Budget line items"
          subtitle="All submitted budget lines across CBC 2027 and Cambridge Academic Year 2026–2027."
        />
        {filteredItems.length === 0 ? (
          <EmptyState
            icon={<Wallet className="w-5 h-5" aria-hidden="true" />}
            title="No budget items recorded yet"
            description={
              permissions.canCreate
                ? "Use the form above to submit your department's term budget allocations."
                : "Budget items submitted by Admissions, Communications/ICT and HR will appear here for review."
            }
            className="border-0 bg-transparent py-8"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--mec-line)] text-[11px] uppercase tracking-[0.04em] text-[var(--mec-muted)]">
                  <th className="text-left font-semibold py-2.5 pr-3">Department &amp; Term</th>
                  <th className="text-left font-semibold py-2.5 px-3">Item</th>
                  <th className="text-right font-semibold py-2.5 px-3">Allocated</th>
                  <th className="text-right font-semibold py-2.5 px-3">Spent</th>
                  <th className="text-right font-semibold py-2.5 px-3">Balance</th>
                  <th className="text-right font-semibold py-2.5 pl-3">Status / Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--mec-line)]">
                {filteredItems.map((item) => {
                  const balance = item.allocatedKes - item.spentKes;
                  const draft = spendDrafts[item.id];
                  return (
                    <tr key={item.id} className="hover:bg-[var(--mec-surface-subtle)]">
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-[var(--mec-ink)]">{item.department}</div>
                        <div className="text-[11.5px] text-[#2457C5] font-medium">
                          {item.termLabel}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-[var(--mec-ink)]">{item.category}</div>
                        <div className="text-[12px] text-[var(--mec-muted)]">
                          {item.description}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums font-medium text-[var(--mec-ink)] whitespace-nowrap">
                        {formatKes(item.allocatedKes)}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                        {permissions.canCreate ? (
                          <input
                            type="number"
                            min={0}
                            aria-label={`Spent amount for ${item.category}`}
                            value={draft !== undefined ? draft : String(item.spentKes)}
                            onChange={(e) =>
                              setSpendDrafts((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            onBlur={(e) => void commitSpend(item.id, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                            }}
                            className="w-[104px] h-[32px] text-right px-2 rounded-[8px] border border-[var(--mec-line-strong)] bg-[var(--mec-surface)] text-[12.5px] tabular-nums"
                          />
                        ) : (
                          formatKes(item.spentKes)
                        )}
                      </td>
                      <td
                        className={`py-3 px-3 text-right tabular-nums font-semibold whitespace-nowrap ${
                          balance < 0
                            ? "text-[var(--mec-overdue-fg)]"
                            : "text-[var(--mec-done-fg)]"
                        }`}
                      >
                        {formatKes(balance)}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-2">
                          <StatusPill tone={statusTone(item.status)} label={item.status} />
                          {permissions.canApprove && item.status !== "Approved" && (
                            <Button
                              type="button"
                              size="sm"
                              variant="blue"
                              disabled={busy}
                              onClick={() =>
                                void postBudget(
                                  { action: "set_status", id: item.id, status: "Approved" },
                                  `Approved "${item.category}".`
                                )
                              }
                            >
                              Approve
                            </Button>
                          )}
                          {permissions.canApprove && item.status === "Pending Review" && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void postBudget(
                                  { action: "set_status", id: item.id, status: "Returned" },
                                  `Returned "${item.category}" for revision.`
                                )
                              }
                            >
                              Return
                            </Button>
                          )}
                          {permissions.canCreate && (
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`Delete ${item.category}`}
                              onClick={() =>
                                void postBudget(
                                  { action: "delete_item", id: item.id },
                                  `Removed "${item.category}".`
                                )
                              }
                              className="inline-flex items-center justify-center w-8 h-8 rounded-[8px] border border-[var(--mec-line)] bg-[var(--mec-surface)] text-[var(--mec-muted)] hover:text-[#C4251D] hover:border-[#F3C4C0] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
