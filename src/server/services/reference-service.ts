import { eq, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications } from "@/db/schema";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Single sequential application reference generator shared by both staff
 * (`enquiry-service.ts`) and public website (`public-enquire-service.ts`).
 * Format: MEC-YYYY-NNNN (e.g. MEC-2027-0042).
 * Uses a transaction-scoped advisory lock so concurrent submissions never collide.
 */
export async function generateApplicationReference(
  tx: DbTx,
  year?: number | null
): Promise<string> {
  const refYear = year ?? new Date().getFullYear();
  const lockKey = `mec_app_ref_${refYear}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  const prefix = `MEC-${refYear}-`;
  const existing = await tx
    .select({ reference: applications.reference })
    .from(applications)
    .where(like(applications.reference, `${prefix}%`));

  let maxSeq = 0;
  for (const row of existing) {
    const rest = row.reference.slice(prefix.length);
    const match = rest.match(/^(\d+)/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }

  let seq = maxSeq + 1;
  while (true) {
    const candidate = `${prefix}${String(seq).padStart(4, "0")}`;
    const [collision] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.reference, candidate))
      .limit(1);
    if (!collision) return candidate;
    seq += 1;
  }
}
