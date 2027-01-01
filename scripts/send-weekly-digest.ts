/**
 * Sends the Monday digest if it is due. The offers job does this every 15 minutes, so the
 * server needs no extra timer. Use this command to run it by itself.
 *
 * Local testing only: --now=2027-01-04T07:05 pretends it is that time in Nairobi.
 */
import "../src/db/load-env";
import { pool } from "../src/db";
import { getAppEnv } from "../src/server/adapters/email-adapter";
import { sendDueWeeklyDigest } from "../src/server/services/weekly-digest-service";

async function main() {
  const nowArg = process.argv.find((a) => a.startsWith("--now="))?.slice("--now=".length);
  let now = new Date();
  if (nowArg) {
    // A pretend week on a shared server would use up the real digest of that week.
    if (getAppEnv() !== "local") throw new Error("--now only works when APP_ENV=local.");
    now = new Date(`${nowArg}+03:00`);
    if (Number.isNaN(now.getTime())) throw new Error("Write --now as 2027-01-04T07:05.");
  }
  // Expiring offers for a pretend date would change real records.
  const result = await sendDueWeeklyDigest(now, { skipMaintenance: Boolean(nowArg) });
  console.log(JSON.stringify(result));
}

main()
  .catch((err) => {
    console.error("Monday digest failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
