import QRCode from "qrcode";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, sources } from "@/db/schema";
import { generateEnquiryCode, qrShortPath } from "@/lib/enquiry-links";
import { getPublicBaseUrl } from "@/server/public-url";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";

export class QrPlacementError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
    this.name = "QrPlacementError";
  }
}

export interface QrPlacement {
  id: string;
  name: string;
  campaign: string | null;
  link: string;
  isActive: boolean;
  createdAt: string;
  /** Null for roles that may only see the dashboard's protected totals. */
  enquiries: number | null;
  enrolled: number | null;
}

function toPlacement(
  row: typeof sources.$inferSelect,
  counts: { enquiries: number; enrolled: number } | null
): QrPlacement {
  return {
    id: row.id,
    name: row.name,
    campaign: row.campaign,
    link: `${getPublicBaseUrl()}${qrShortPath(row.shortCode ?? "")}`,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    enquiries: counts?.enquiries ?? null,
    enrolled: counts?.enrolled ?? null,
  };
}

export async function listQrPlacements(actor: Pick<SessionUser, "role">): Promise<QrPlacement[]> {
  // Small counts can identify a family, so aggregate-only roles read results on the dashboard,
  // where low numbers are hidden.
  const canSeeCounts =
    hasCapability(actor.role, "dashboard.view_all") &&
    !hasCapability(actor.role, "dashboard.view_aggregate_only");

  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(sources)
      .where(eq(sources.channel, "qr_code"))
      .orderBy(desc(sources.isActive), desc(sources.createdAt)),
    canSeeCounts
      ? db
          .select({
            sourceId: applications.firstSourceId,
            enquiries: sql<number>`count(*)::int`,
            enrolled: sql<number>`count(*) FILTER (WHERE ${applications.stage} = 'enrolled')::int`,
          })
          .from(applications)
          .where(
            and(
              eq(applications.firstChannel, "qr_code"),
              sql`${applications.stage} <> 'closed_duplicate'`
            )
          )
          .groupBy(applications.firstSourceId)
      : Promise.resolve([]),
  ]);

  const bySource = new Map(countRows.map((c) => [c.sourceId, c]));
  return rows
    .filter((r) => r.shortCode)
    .map((r) =>
      toPlacement(r, canSeeCounts ? (bySource.get(r.id) ?? { enquiries: 0, enrolled: 0 }) : null)
    );
}

export async function createQrPlacement(
  input: { name: string; campaign?: string | null },
  actor: SessionUser
): Promise<QrPlacement> {
  const name = input.name.trim().replace(/\s+/g, " ");
  const campaign = input.campaign?.trim() || null;

  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('qr_placement_create'))`);

    // Reports group by name, so two placements must never share one.
    const [sameName] = await tx
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.channel, "qr_code"), sql`lower(${sources.name}) = lower(${name})`))
      .limit(1);
    if (sameName) {
      throw new QrPlacementError(
        "There is already a QR code with this name. Add the place or month to tell them apart.",
        409
      );
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const [created] = await tx
        .insert(sources)
        .values({
          channel: "qr_code",
          name,
          campaign,
          shortCode: generateEnquiryCode(),
          createdBy: actor.id,
        })
        .onConflictDoNothing({ target: sources.shortCode })
        .returning();
      if (created) return created;
    }
    throw new Error("Could not create a unique QR code.");
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "qr_placement.create",
    entityType: "source",
    entityId: row.id,
    afterJson: { name: row.name, campaign: row.campaign, shortCode: row.shortCode },
  });
  return toPlacement(row, null);
}

export async function setQrPlacementActive(
  id: string,
  isActive: boolean,
  actor: SessionUser
): Promise<void> {
  const [row] = await db
    .update(sources)
    .set({ isActive })
    .where(and(eq(sources.id, id), eq(sources.channel, "qr_code")))
    .returning();
  if (!row) throw new QrPlacementError("QR code not found.", 404);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: isActive ? "qr_placement.restore" : "qr_placement.retire",
    entityType: "source",
    entityId: row.id,
    afterJson: { name: row.name, isActive },
  });
}

export async function renderQrPlacementImage(
  id: string,
  format: "png" | "svg"
): Promise<{ body: Uint8Array<ArrayBuffer>; contentType: string; filename: string }> {
  const [row] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.id, id), eq(sources.channel, "qr_code")))
    .limit(1);
  if (!row?.shortCode) throw new QrPlacementError("QR code not found.", 404);

  const link = `${getPublicBaseUrl()}${qrShortPath(row.shortCode)}`;
  // Level Q still scans with about a quarter of the code damaged, for banners and matatus.
  const options = { errorCorrectionLevel: "Q", margin: 4 } as const;
  const image =
    format === "svg"
      ? Buffer.from(await QRCode.toString(link, { ...options, type: "svg" }), "utf8")
      : await QRCode.toBuffer(link, { ...options, type: "png", width: 1600 });

  const slug = row.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return {
    body: new Uint8Array(image),
    contentType: format === "svg" ? "image/svg+xml" : "image/png",
    filename: `mec-qr-${slug || row.shortCode}.${format}`,
  };
}
