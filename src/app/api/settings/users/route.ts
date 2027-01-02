import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { isDemoAccount } from "@/server/auth/demo-access";
import { hashPassword, validatePasswordPolicy } from "@/server/auth/password";
import { logAudit } from "@/server/services/audit-service";
import {
  getUserOwnershipCounts,
  reassignAndOptionallyDeactivateUser,
} from "@/server/services/user-service";

const createUserSchema = z.object({
  name: z.string().trim().min(2, "Enter the staff member's full name.").max(160),
  email: z.string().trim().max(180).email("Enter a valid email address."),
  role: z.enum([
    "super_admin",
    "head_of_admissions",
    "admissions_officer",
    "marketing",
    "leadership",
    "front_office",
    "hr_officer",
  ]),
  password: z.string().min(10, "Temporary password must be at least 10 characters.").max(128),
  sectionSlugs: z.array(z.string().max(40)).max(10).optional().default([]),
});

const patchUserSchema = z.object({
  id: z.string().uuid(),
  role: z
    .enum([
      "super_admin",
      "head_of_admissions",
      "admissions_officer",
      "marketing",
      "leadership",
      "front_office",
      "hr_officer",
    ])
    .optional(),
  status: z.enum(["active", "deactivated"]).optional(),
  sectionSlugs: z.array(z.string()).optional(),
  reassignToUserId: z.string().uuid().optional().nullable(),
});

export async function GET() {
  try {
    await requireApiPermission("settings.users_and_system");
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        status: users.status,
        sectionSlugs: users.sectionSlugs,
        totpEnabled: users.totpEnabled,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(asc(users.name));

    const enriched = await Promise.all(
      rows.map(async (u) => {
        const counts = await getUserOwnershipCounts(u.id);
        return { ...u, ...counts };
      })
    );

    return NextResponse.json({ users: enriched });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/users error:", err);
    return NextResponse.json({ error: "Failed to load users." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const body = await request.json();
    const parsed = createUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid user data." },
        { status: 400 }
      );
    }

    const policyErr = validatePasswordPolicy(parsed.data.password);
    if (policyErr) {
      return NextResponse.json({ error: policyErr }, { status: 400 });
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing.length > 0) {
      return NextResponse.json(
        { error: "A user with that email already exists." },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const [created] = await db
      .insert(users)
      .values({
        name: parsed.data.name,
        email,
        role: parsed.data.role,
        passwordHash,
        status: "active",
        sectionSlugs: parsed.data.sectionSlugs,
      })
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        status: users.status,
        sectionSlugs: users.sectionSlugs,
        totpEnabled: users.totpEnabled,
        createdAt: users.createdAt,
      });

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "user.create",
      entityType: "user",
      entityId: created.id,
      afterJson: { name: created.name, email: created.email, role: created.role },
    });

    return NextResponse.json({ user: created }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("POST /api/settings/users error:", err);
    return NextResponse.json({ error: "Failed to create user." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireApiPermission("settings.users_and_system");
    const body = await request.json();
    const parsed = patchUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update." },
        { status: 400 }
      );
    }

    const [before] = await db
      .select()
      .from(users)
      .where(eq(users.id, parsed.data.id))
      .limit(1);
    if (!before) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    // One tester's change would remove the account from the login page for everyone.
    if (isDemoAccount(before) && (parsed.data.role || parsed.data.status)) {
      return NextResponse.json(
        { error: "A shared demo sign-in cannot be deactivated or given another role here." },
        { status: 403 }
      );
    }

    // Prevent locking out the institution by demoting/deactivating the last active Super Admin
    if (
      before.role === "super_admin" &&
      ((parsed.data.role && parsed.data.role !== "super_admin") ||
        parsed.data.status === "deactivated")
    ) {
      const otherAdmins = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, "super_admin"), eq(users.status, "active")));
      if (otherAdmins.length <= 1) {
        return NextResponse.json(
          { error: "Cannot demote or deactivate the only active Super Admin account." },
          { status: 400 }
        );
      }
    }

    if (parsed.data.status === "deactivated" || parsed.data.reassignToUserId) {
      try {
        const res = await reassignAndOptionallyDeactivateUser({
          targetUserId: parsed.data.id,
          deactivate: parsed.data.status === "deactivated",
          reassignToUserId: parsed.data.reassignToUserId,
          actor,
        });
        if (parsed.data.status === "deactivated") {
          await db.delete(sessions).where(eq(sessions.userId, parsed.data.id));
        }
        const [updated] = await db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            status: users.status,
            sectionSlugs: users.sectionSlugs,
            totpEnabled: users.totpEnabled,
          })
          .from(users)
          .where(eq(users.id, parsed.data.id))
          .limit(1);

        return NextResponse.json({ user: updated, reassignment: res });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Could not reassign/deactivate user." },
          { status: 400 }
        );
      }
    }

    const [updated] = await db
      .update(users)
      .set({
        role: parsed.data.role ?? before.role,
        status: parsed.data.status ?? before.status,
        sectionSlugs: parsed.data.sectionSlugs ?? before.sectionSlugs,
        updatedAt: new Date(),
      })
      .where(eq(users.id, parsed.data.id))
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        status: users.status,
        sectionSlugs: users.sectionSlugs,
        totpEnabled: users.totpEnabled,
      });

    // Revoke all active sessions whenever a user's role or active status changes (prevents privilege carryover)
    let sessionsRevoked = 0;
    if (
      (parsed.data.role && parsed.data.role !== before.role) ||
      (parsed.data.status && parsed.data.status !== before.status)
    ) {
      const removed = await db
        .delete(sessions)
        .where(eq(sessions.userId, updated.id))
        .returning({ id: sessions.id });
      sessionsRevoked = removed.length;
    }

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "user.update",
      entityType: "user",
      entityId: updated.id,
      beforeJson: {
        role: before.role,
        status: before.status,
        sectionSlugs: before.sectionSlugs,
      },
      afterJson: {
        role: updated.role,
        status: updated.status,
        sectionSlugs: updated.sectionSlugs,
        sessionsRevoked,
      },
    });

    return NextResponse.json({ user: updated });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("PATCH /api/settings/users error:", err);
    return NextResponse.json({ error: "Failed to update user." }, { status: 500 });
  }
}
