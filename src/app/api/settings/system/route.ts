import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  channelSlaTargets,
  publicHolidays,
  systemSettings,
  workingHours,
} from "@/db/schema";
import { requireApiPermission } from "@/server/auth/session";
import { hasCapability } from "@/server/auth/rbac";
import { logAudit } from "@/server/services/audit-service";
import { recalculateOpenResponseClocks } from "@/server/services/clock-and-jobs-service";

const patchSystemSchema = z.object({
  admissionNumberPattern: z.string().max(200).optional(),
  retentionCleanupEnabled: z.boolean().optional(),
  retentionMonths: z.number().int().min(1).max(120).optional(),
  stalledLeadDays: z.number().int().min(1).max(90).optional(),
  warningThresholdPercent: z.number().int().min(10).max(95).optional(),
  slaUpdates: z
    .array(
      z.object({
        channel: z.enum([
          "website",
          "email",
          "telephone",
          "walk_in",
          "open_day",
          "qr_code",
          "referral",
          "social_media",
          "other_manual",
        ]),
        targetWorkingMinutes: z
          .number()
          .int()
          .refine(
            (n) => n === 0 || (n >= 15 && n <= 4800),
            "Choose Same working day (0) or between 15 and 4800 working minutes."
          ),
      })
    )
    .optional(),
});

export async function GET() {
  try {
    await requireApiPermission("settings.pipeline_templates_sla");

    const [settingsRows, slaRows, hoursRows, holidayRows] = await Promise.all([
      db.select().from(systemSettings),
      db.select().from(channelSlaTargets).orderBy(asc(channelSlaTargets.channel)),
      db.select().from(workingHours).orderBy(asc(workingHours.dayOfWeek)),
      db.select().from(publicHolidays).orderBy(asc(publicHolidays.holidayDate)),
    ]);

    const settingsMap = Object.fromEntries(settingsRows.map((s) => [s.key, s.value]));

    return NextResponse.json({
      settings: settingsMap,
      slaTargets: slaRows,
      workingHours: hoursRows,
      publicHolidays: holidayRows,
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/system error:", err);
    return NextResponse.json({ error: "Failed to load settings." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireApiPermission("settings.pipeline_templates_sla");
    const body = await request.json();
    const parsed = patchSystemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid settings." },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Validate regex if admissionNumberPattern is non-empty
    if (data.admissionNumberPattern !== undefined && data.admissionNumberPattern.trim() !== "") {
      try {
        new RegExp(data.admissionNumberPattern);
      } catch {
        return NextResponse.json(
          { error: "Admission number pattern is not a valid regular expression." },
          { status: 400 }
        );
      }
    }

    // Only Super Admin can toggle DPA retention cleanup
    if (
      data.retentionCleanupEnabled !== undefined &&
      !hasCapability(actor.role, "settings.users_and_system")
    ) {
      return NextResponse.json(
        { error: "Only a Super Admin can change retention cleanup settings." },
        { status: 403 }
      );
    }

    const updates: Array<{ key: string; value: unknown }> = [];
    if (data.admissionNumberPattern !== undefined) {
      updates.push({
        key: "admission_number_pattern",
        value: data.admissionNumberPattern.trim(),
      });
    }
    if (data.retentionCleanupEnabled !== undefined) {
      updates.push({
        key: "retention_cleanup_enabled",
        value: data.retentionCleanupEnabled,
      });
    }
    if (data.retentionMonths !== undefined) {
      updates.push({ key: "retention_months", value: data.retentionMonths });
    }
    if (data.stalledLeadDays !== undefined) {
      updates.push({ key: "stalled_lead_days", value: data.stalledLeadDays });
    }

    for (const u of updates) {
      const [before] = await db
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, u.key))
        .limit(1);

      await db
        .insert(systemSettings)
        .values({
          key: u.key,
          value: u.value as never,
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: {
            value: u.value as never,
            updatedBy: actor.id,
            updatedAt: new Date(),
          },
        });

      await logAudit({
        userId: actor.id,
        userEmail: actor.email,
        userRole: actor.role,
        action: "settings.update",
        entityType: "system_setting",
        entityId: u.key,
        beforeJson: before ? { value: before.value } : null,
        afterJson: { value: u.value },
      });
    }

    if (data.warningThresholdPercent !== undefined || (data.slaUpdates && data.slaUpdates.length > 0)) {
      const beforeSlaRows = await db.select().from(channelSlaTargets);
      const beforeByChannel = new Map(beforeSlaRows.map((s) => [s.channel, s]));

      const recalc = await db.transaction(async (tx) => {
        if (data.warningThresholdPercent !== undefined) {
          await tx.update(channelSlaTargets).set({
            warningThresholdPercent: data.warningThresholdPercent,
            updatedAt: new Date(),
          });
        }
        if (data.slaUpdates) {
          for (const sla of data.slaUpdates) {
            await tx
              .update(channelSlaTargets)
              .set({
                targetWorkingMinutes: sla.targetWorkingMinutes,
                updatedAt: new Date(),
              })
              .where(eq(channelSlaTargets.channel, sla.channel));
          }
        }
        return recalculateOpenResponseClocks(tx);
      });

      if (data.warningThresholdPercent !== undefined) {
        await logAudit({
          userId: actor.id,
          userEmail: actor.email,
          userRole: actor.role,
          action: "settings.sla_warning_threshold_update",
          entityType: "channel_sla_target",
          afterJson: { warningThresholdPercent: data.warningThresholdPercent, ...recalc },
        });
      }

      if (data.slaUpdates) {
        for (const sla of data.slaUpdates) {
          const before = beforeByChannel.get(sla.channel);
          await logAudit({
            userId: actor.id,
            userEmail: actor.email,
            userRole: actor.role,
            action: "settings.sla_update",
            entityType: "channel_sla_target",
            entityId: sla.channel,
            beforeJson: before ? { targetWorkingMinutes: before.targetWorkingMinutes } : null,
            afterJson: { targetWorkingMinutes: sla.targetWorkingMinutes, ...recalc },
          });
        }
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("PATCH /api/settings/system error:", err);
    return NextResponse.json({ error: "Failed to save settings." }, { status: 500 });
  }
}
