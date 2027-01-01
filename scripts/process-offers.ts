import "../src/db/load-env";
import { pool } from "../src/db";
import { verifyUploadsReadAccess } from "../src/server/services/document-service";
import { processBulkEmailBatches } from "../src/server/services/bulk-email-service";
import { processMessagingJobs } from "../src/server/services/message-service";
import { processDueSequenceDrafts } from "../src/server/services/sequence-service";
import { processOfferMaintenance } from "../src/server/services/stage-service";
import { sendDueWeeklyDigest } from "../src/server/services/weekly-digest-service";

async function main() {
  const uploadsCheck = await verifyUploadsReadAccess();
  const result = await processOfferMaintenance();
  const messaging = await processMessagingJobs();
  const bulk = await processBulkEmailBatches();
  const sequencesRes = await processDueSequenceDrafts();

  // A digest fault must not hide the results of the work above, so it is reported after them.
  let digest: Awaited<ReturnType<typeof sendDueWeeklyDigest>> | null = null;
  let digestError: unknown = null;
  try {
    digest = await sendDueWeeklyDigest();
  } catch (err) {
    digestError = err;
  }

  console.log(
    JSON.stringify({
      ok: true,
      timestamp: new Date().toISOString(),
      uploadsVerified: true,
      checkedDocumentId: uploadsCheck.checkedDocumentId,
      lapsedCount: result.lapsed.lapsedCount,
      offerRemindedCount: result.reminded.remindedCount,
      slaWarnedCount: result.slaWarnings.warnedCount,
      taskRemindersCount: result.tasksAndStalled.taskRemindersCount,
      stalledFlaggedCount: result.tasksAndStalled.stalledFlaggedCount,
      stuckMarkedUncertain: messaging.stuckMarkedUncertain,
      visitRemindersDrafted: messaging.visitRemindersDrafted,
      scheduledDispatched: messaging.scheduledDispatched,
      retriesDispatched: messaging.retriesDispatched,
      bulkSent: bulk.bulkSent,
      bulkSkipped: bulk.bulkSkipped,
      bulkFailed: bulk.bulkFailed,
      bulkHeldQuietHours: bulk.bulkHeldQuietHours,
      sequenceDraftsCreated: sequencesRes.draftsCreated,
      sequenceStoppedIneligible: sequencesRes.stoppedIneligible,
      sequenceMissingLangWarned: sequencesRes.missingLanguageWarned,
      digest: digest ?? "failed",
    })
  );
  if (digestError) throw digestError;
  await pool.end();
}

main().catch(async (err) => {
  console.error("Scheduled maintenance job failed:", err instanceof Error ? err.message : err);
  await pool.end().catch(() => {});
  process.exit(1);
});
