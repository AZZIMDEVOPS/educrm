import "../src/db/load-env";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "../src/db";
import { getInboundMailboxProvider } from "../src/server/adapters/inbound-mailbox-adapter";
import { getUploadsDir, verifyUploadsReadAccess } from "../src/server/services/document-service";
import { processInboundMailbox } from "../src/server/services/inbound-email-service";

async function verifyInboundStartupChecks() {
  // 1. Verify database connectivity
  await db.execute(sql`SELECT 1`);

  // 2. Verify configured inbound provider is allowed (refuses non-fake until 6b-4)
  const provider = getInboundMailboxProvider();

  // 3. Verify uploads directory read access + existing encrypted document decrypt check
  await verifyUploadsReadAccess();

  // 4. Part 2E: Verify the job can write, read back, and delete a small probe file inside UPLOADS_DIR
  const uploadsDir = getUploadsDir();
  const probeName = `.mec-inbound-probe-${crypto.randomUUID()}.tmp`;
  const probePath = path.join(uploadsDir, probeName);
  const expected = `mec-one-inbound-probe:${Date.now()}`;
  try {
    await fs.mkdir(uploadsDir, { recursive: true });
    await fs.writeFile(probePath, expected, "utf8");
    const actual = await fs.readFile(probePath, "utf8");
    if (actual !== expected) {
      throw new Error("Probe file content mismatch.");
    }
    await fs.unlink(probePath);
  } catch (err) {
    await fs.unlink(probePath).catch(() => {});
    throw new Error(
      `Inbound startup check failed: cannot write/read/delete probe file in ${uploadsDir}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  return { providerName: provider.name, uploadsDir };
}

async function main() {
  const startup = await verifyInboundStartupChecks();
  const result = await processInboundMailbox();
  console.log(
    JSON.stringify({
      ok: true,
      timestamp: new Date().toISOString(),
      provider: startup.providerName,
      uploadsReady: true,
      uploadsWriteVerified: true,
      ...result,
    })
  );
  await pool.end();
}

main().catch(async (err) => {
  console.error(
    "Inbound email sync job failed:",
    err instanceof Error ? err.message : err
  );
  await pool.end().catch(() => {});
  process.exit(1);
});
