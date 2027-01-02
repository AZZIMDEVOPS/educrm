import React from "react";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { inAppAlerts } from "@/db/schema";
import { requirePageAuth } from "@/server/auth/session";
import {
  formatRoleLabel,
  getDefaultLandingPath,
  getNavItemsForRole,
  hasCapability,
  isDataInputRole,
} from "@/server/auth/rbac";
import { AppShell, type ShellAlertItem } from "@/components/layout/AppShell";

export default async function AuthenticatedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requirePageAuth();
  const navItems = getNavItemsForRole(user.role);

  const canSearchFamilies =
    hasCapability(user.role, "family.view_all") ||
    hasCapability(user.role, "family.view_assigned") ||
    hasCapability(user.role, "family.view_own_entries");
  const canCreateEnquiry =
    isDataInputRole(user.role) && hasCapability(user.role, "enquiry.create");
  const canSeeAlerts = true;

  let alerts: ShellAlertItem[] = [];
  let totalAlertsCount = 0;

  if (canSeeAlerts) {
    const canFilterTeam =
      user.role === "super_admin" || user.role === "head_of_admissions";
    const alertWhere = and(
      isNull(inAppAlerts.acknowledgedAt),
      canFilterTeam
        ? or(
            eq(inAppAlerts.recipientRole, "head_of_admissions"),
            eq(inAppAlerts.recipientRole, user.role),
            eq(inAppAlerts.recipientUserId, user.id)
          )!
        : or(
            eq(inAppAlerts.recipientRole, user.role),
            eq(inAppAlerts.recipientUserId, user.id)
          )!
    );

    const [countRows, alertRows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(inAppAlerts)
        .where(alertWhere),
      db
        .select({
          id: inAppAlerts.id,
          kind: inAppAlerts.kind,
          message: inAppAlerts.message,
          familyId: inAppAlerts.familyId,
          createdAt: inAppAlerts.createdAt,
        })
        .from(inAppAlerts)
        .where(alertWhere)
        .orderBy(desc(inAppAlerts.createdAt))
        .limit(8),
    ]);

    totalAlertsCount = Number(countRows[0]?.count ?? alertRows.length);
    alerts = alertRows.map((a) => ({
      id: a.id,
      kind: a.kind,
      message: a.message,
      familyId: a.familyId,
      createdAt: a.createdAt.toISOString(),
    }));
  }

  return (
    <AppShell
      userName={user.name}
      userEmail={user.email}
      roleLabel={formatRoleLabel(user.role)}
      homeHref={getDefaultLandingPath(user.role)}
      navItems={navItems}
      canSearchFamilies={canSearchFamilies}
      canCreateEnquiry={canCreateEnquiry}
      canSeeAlerts={canSeeAlerts}
      initialAlerts={alerts}
      initialAlertsCount={totalAlertsCount}
    >
      {children}
    </AppShell>
  );
}
