import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  ALL_BUDGET_TERMS,
  ALL_DEPARTMENTS,
  getBudgetWorkspace,
  mutateBudgetWorkspace,
} from "@/server/services/budget-service";
import {
  monetaryKesSchema,
  optionalSafeTextSchema,
  safeTextSchema,
} from "@/lib/validation";

const budgetMutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add_item"),
    department: z.enum(ALL_DEPARTMENTS as unknown as [string, ...string[]]),
    termLabel: z.enum(ALL_BUDGET_TERMS as unknown as [string, ...string[]]).optional(),
    category: safeTextSchema("Category", 2, 80),
    description: safeTextSchema("Description", 2, 240),
    allocatedKes: monetaryKesSchema,
    spentKes: monetaryKesSchema.optional().default(0),
    notes: optionalSafeTextSchema("Notes", 300),
  }),
  z.object({
    action: z.literal("update_spend"),
    id: safeTextSchema("Budget item ID", 1, 80),
    spentKes: monetaryKesSchema,
  }),
  z.object({
    action: z.literal("delete_item"),
    id: safeTextSchema("Budget item ID", 1, 80),
  }),
  z.object({
    action: z.literal("set_status"),
    id: safeTextSchema("Budget item ID", 1, 80),
    status: z.enum(["Approved", "Returned", "Pending Review"]),
  }),
]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const res = await getBudgetWorkspace(user);
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not load budget." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const raw = await req.json().catch(() => null);
    const parsed = budgetMutationSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid budget input." },
        { status: 400 }
      );
    }
    const res = await mutateBudgetWorkspace(user, parsed.data as Record<string, unknown>);
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    const msg = err instanceof Error ? err.message : "Could not update budget.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
