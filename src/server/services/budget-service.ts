import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import type { UserRole } from "@/server/auth/rbac";
import { ForbiddenError } from "./family-service";
import {
  ALL_BUDGET_TERMS,
  ALL_DEPARTMENTS,
  type BudgetDepartment,
  type BudgetItemStatus,
  type BudgetLineItem,
  type BudgetPermissions,
  type BudgetTermLabel,
  type BudgetWorkspaceData,
} from "@/lib/budget-constants";

export {
  ALL_BUDGET_TERMS,
  ALL_DEPARTMENTS,
  type BudgetDepartment,
  type BudgetItemStatus,
  type BudgetLineItem,
  type BudgetPermissions,
  type BudgetTermLabel,
  type BudgetWorkspaceData,
};

const BUDGET_KEY = "budget_workspace_v1";

export function getBudgetPermissions(role: UserRole): BudgetPermissions {
  switch (role) {
    case "leadership": // COO — executive review, reports & approval sign-off
      return {
        canView: true,
        canCreate: false,
        canApprove: true,
        allowedDepartments: [...ALL_DEPARTMENTS],
      };
    case "head_of_admissions": // ADMIN — simplified executive & departmental viewing
    case "super_admin": // SUPER ADMIN (ICT Officer) — full oversight
      return {
        canView: true,
        canCreate: false,
        canApprove: false,
        allowedDepartments: [...ALL_DEPARTMENTS],
      };
    case "marketing": // COMMUNICATIONS/ICT OFFICER — operational budget input
      return {
        canView: true,
        canCreate: true,
        canApprove: false,
        allowedDepartments: [...ALL_DEPARTMENTS],
      };
    default:
      return {
        canView: false,
        canCreate: false,
        canApprove: false,
        allowedDepartments: [],
      };
  }
}

function createEmptyWorkspace(): BudgetWorkspaceData {
  return {
    fiscalYear: "2027 (CBC Term 1 · Cambridge 2026-2027 Term 2)",
    currency: "KES",
    items: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function getBudgetWorkspace(user: SessionUser): Promise<{
  data: BudgetWorkspaceData;
  permissions: BudgetPermissions;
}> {
  const permissions = getBudgetPermissions(user.role);
  if (!permissions.canView) {
    throw new ForbiddenError("You do not have access to the Budget module.");
  }

  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, BUDGET_KEY))
    .limit(1);

  const base =
    row?.value && typeof row.value === "object"
      ? (row.value as Partial<BudgetWorkspaceData>)
      : null;

  const allItems = Array.isArray(base?.items) ? base!.items : [];
  // Input roles see only their own permitted departments; executive/report roles see all departments
  const scopedItems =
    user.role === "leadership" ||
    user.role === "head_of_admissions" ||
    user.role === "super_admin"
      ? allItems
      : allItems.filter((item) => permissions.allowedDepartments.includes(item.department));

  return {
    data: {
      fiscalYear: base?.fiscalYear || createEmptyWorkspace().fiscalYear,
      currency: "KES",
      items: scopedItems,
      updatedAt: base?.updatedAt || new Date().toISOString(),
    },
    permissions,
  };
}

async function readFullBudget(): Promise<BudgetWorkspaceData> {
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, BUDGET_KEY))
    .limit(1);

  if (!row?.value || typeof row.value !== "object") {
    return createEmptyWorkspace();
  }
  const v = row.value as Partial<BudgetWorkspaceData>;
  return {
    fiscalYear: v.fiscalYear || createEmptyWorkspace().fiscalYear,
    currency: "KES",
    items: Array.isArray(v.items) ? v.items : [],
    updatedAt: v.updatedAt || new Date().toISOString(),
  };
}

export async function mutateBudgetWorkspace(
  actor: SessionUser,
  body: Record<string, unknown>
): Promise<{ data: BudgetWorkspaceData; permissions: BudgetPermissions }> {
  const permissions = getBudgetPermissions(actor.role);
  if (!permissions.canView) {
    throw new ForbiddenError("You do not have access to the Budget module.");
  }

  const full = await readFullBudget();
  const action = String(body.action ?? "");
  const now = new Date().toISOString();

  if (action === "add_item") {
    if (!permissions.canCreate) {
      throw new ForbiddenError("Only operational staff can submit budget line items.");
    }
    const department = String(body.department ?? "") as BudgetDepartment;
    if (!permissions.allowedDepartments.includes(department)) {
      throw new ForbiddenError("You can only add budget items for your own department.");
    }
    const termLabel = (ALL_BUDGET_TERMS.includes(body.termLabel as BudgetTermLabel)
      ? body.termLabel
      : "CBC Term 1, 2027") as BudgetTermLabel;
    const category = String(body.category ?? "").trim().slice(0, 80);
    const description = String(body.description ?? "").trim().slice(0, 240);
    const allocatedKes = Math.max(0, Math.round(Number(body.allocatedKes ?? 0) || 0));
    const spentKes = Math.max(0, Math.round(Number(body.spentKes ?? 0) || 0));
    const notes = String(body.notes ?? "").trim().slice(0, 300);

    if (!category || !description) {
      throw new Error("Enter both a budget category and description.");
    }

    const item: BudgetLineItem = {
      id: `bud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      department,
      termLabel,
      category,
      description,
      allocatedKes,
      spentKes,
      status: "Pending Review",
      notes,
      updatedAt: now,
      updatedByName: actor.name,
    };
    full.items.unshift(item);
  } else if (action === "update_spend") {
    if (!permissions.canCreate) {
      throw new ForbiddenError("Only operational staff can update spend amounts.");
    }
    const id = String(body.id ?? "");
    const spentKes = Math.max(0, Math.round(Number(body.spentKes ?? 0) || 0));
    const target = full.items.find((i) => i.id === id);
    if (!target) throw new Error("Budget line item not found.");
    if (!permissions.allowedDepartments.includes(target.department)) {
      throw new ForbiddenError("You can only edit items in your own department.");
    }
    target.spentKes = spentKes;
    target.updatedAt = now;
    target.updatedByName = actor.name;
  } else if (action === "delete_item") {
    if (!permissions.canCreate) {
      throw new ForbiddenError("Only operational staff can delete draft/submitted items.");
    }
    const id = String(body.id ?? "");
    const target = full.items.find((i) => i.id === id);
    if (!target) throw new Error("Budget line item not found.");
    if (!permissions.allowedDepartments.includes(target.department)) {
      throw new ForbiddenError("You can only delete items in your own department.");
    }
    full.items = full.items.filter((i) => i.id !== id);
  } else if (action === "set_status") {
    if (!permissions.canApprove) {
      throw new ForbiddenError("Only the COO can approve or return budget line items.");
    }
    const id = String(body.id ?? "");
    const status = body.status as BudgetItemStatus;
    if (!["Approved", "Returned", "Pending Review"].includes(status)) {
      throw new Error("Invalid approval status.");
    }
    const target = full.items.find((i) => i.id === id);
    if (!target) throw new Error("Budget line item not found.");
    target.status = status;
    target.updatedAt = now;
    target.updatedByName = actor.name;
  } else {
    throw new Error("Unknown budget action.");
  }

  full.updatedAt = now;
  await db
    .insert(systemSettings)
    .values({
      key: BUDGET_KEY,
      value: full,
      description: "Moi Educational Centre Budget & Spend Tracking",
      updatedBy: actor.id,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: full,
        updatedBy: actor.id,
        updatedAt: new Date(),
      },
    });

  return getBudgetWorkspace(actor);
}

export async function buildBudgetWorkbook(data: BudgetWorkspaceData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PREMIUM EDUCATIONAL INSTITUTION CRM";
  wb.created = new Date();

  const ws = wb.addWorksheet("School Budget");
  ws.mergeCells("A1:H1");
  const title = ws.getCell("A1");
  title.value = `MOI EDUCATIONAL CENTRE — BUDGET REPORT (${data.fiscalYear})`;
  title.font = { name: "Poppins", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
  title.alignment = { vertical: "middle", horizontal: "center" };
  ws.getRow(1).height = 28;

  const headers = [
    "DEPARTMENT",
    "TERM / CALENDAR",
    "CATEGORY",
    "DESCRIPTION",
    "ALLOCATED (KES)",
    "SPENT (KES)",
    "BALANCE (KES)",
    "STATUS",
  ];
  const hRow = ws.getRow(3);
  hRow.height = 24;
  headers.forEach((h, i) => {
    const c = hRow.getCell(i + 1);
    c.value = h;
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
    c.alignment = { vertical: "middle", horizontal: i >= 4 && i <= 6 ? "right" : "left" };
  });

  let rIdx = 4;
  for (const item of data.items) {
    const row = ws.getRow(rIdx);
    row.getCell(1).value = item.department;
    row.getCell(2).value = item.termLabel;
    row.getCell(3).value = item.category;
    row.getCell(4).value = item.description;
    row.getCell(5).value = item.allocatedKes;
    row.getCell(6).value = item.spentKes;
    row.getCell(7).value = {
      formula: `E${rIdx}-F${rIdx}`,
      result: item.allocatedKes - item.spentKes,
    };
    row.getCell(8).value = item.status;
    row.getCell(5).numFmt = "#,##0";
    row.getCell(6).numFmt = "#,##0";
    row.getCell(7).numFmt = "#,##0";
    rIdx++;
  }

  const totalAllocated = data.items.reduce((s, i) => s + i.allocatedKes, 0);
  const totalSpent = data.items.reduce((s, i) => s + i.spentKes, 0);
  const gRow = ws.getRow(rIdx);
  gRow.height = 24;
  gRow.getCell(1).value = "GRAND TOTAL";
  gRow.getCell(5).value = totalAllocated;
  gRow.getCell(6).value = totalSpent;
  gRow.getCell(7).value = totalAllocated - totalSpent;
  gRow.getCell(5).numFmt = "#,##0";
  gRow.getCell(6).numFmt = "#,##0";
  gRow.getCell(7).numFmt = "#,##0";
  for (let i = 1; i <= 8; i++) {
    const c = gRow.getCell(i);
    c.font = { name: "Poppins", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2457C5" } };
  }

  const widths = [26, 26, 20, 34, 18, 18, 18, 16];
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
