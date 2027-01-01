import "../src/db/load-env";
import { pool } from "../src/db";
import { syncSocialFeeds } from "../src/server/services/social-feed-service";

/** Reads the connected social media pages once. Run every 5 minutes. */
async function main() {
  const result = await syncSocialFeeds();
  console.log(JSON.stringify({ ok: true, timestamp: new Date().toISOString(), ...result }));
  await pool.end();
}

main().catch(async (err) => {
  console.error("Social media job failed:", err instanceof Error ? err.message : err);
  await pool.end().catch(() => {});
  process.exit(1);
});
