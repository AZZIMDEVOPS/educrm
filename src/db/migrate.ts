import "./load-env";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Pool } from "pg";
import { readMigrationFiles } from "drizzle-orm/migrator";

const MIGRATIONS_FOLDER = path.resolve(process.cwd(), "drizzle");

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

/**
 * Applies pending migrations in order, each in its own transaction. Drizzle's own migrate()
 * runs them all in one, which PostgreSQL rejects on an empty database: a value added to an
 * enum (0005) cannot be used (0007) until the transaction that added it has committed.
 * Uses Drizzle's table and its rule for what is pending, so existing databases carry on
 * from where they are.
 */
async function applyPendingMigrations(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);
    const last = await client.query<{ created_at: string | null }>(
      `SELECT max(created_at)::text AS created_at FROM "drizzle"."__drizzle_migrations"`
    );
    const lastApplied = Number(last.rows[0]?.created_at ?? 0);

    for (const migration of readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER })) {
      if (migration.folderMillis <= lastApplied) continue;
      await client.query("BEGIN");
      try {
        for (const statement of migration.sql) {
          await client.query(statement);
        }
        await client.query(
          `INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)`,
          [migration.hash, migration.folderMillis]
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    client.release();
  }
}

/**
 * Safely runs Drizzle SQL migrations.
 * If the database was originally created with `drizzle-kit push` (tables exist
 * in `public`, but `drizzle.__drizzle_migrations` has no entries yet), marks
 * `0000_baseline` as applied before running subsequent migrations.
 */
async function runMigrations() {
  const databaseUrl =
    process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/mec_one";

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const client = await pool.connect();
    try {
      const usersTableRes = await client.query<{ reg: string | null }>(
        `SELECT to_regclass('public.users') AS reg`
      );
      const hasExistingSchema = Boolean(usersTableRes.rows[0]?.reg);

      const migTableRes = await client.query<{ reg: string | null }>(
        `SELECT to_regclass('drizzle.__drizzle_migrations') AS reg`
      );
      let recordedCount = 0;
      if (migTableRes.rows[0]?.reg) {
        const countRes = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM drizzle.__drizzle_migrations`
        );
        recordedCount = Number(countRes.rows[0]?.cnt ?? 0);
      }

      if (hasExistingSchema && recordedCount === 0) {
        const journalPath = path.join(MIGRATIONS_FOLDER, "meta", "_journal.json");
        const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
          entries: JournalEntry[];
        };
        const baseline = journal.entries[0];
        if (!baseline || baseline.tag !== "0000_baseline") {
          throw new Error("Expected 0000_baseline as first Drizzle migration entry.");
        }
        const baselineSql = fs.readFileSync(
          path.join(MIGRATIONS_FOLDER, `${baseline.tag}.sql`),
          "utf8"
        );
        const hash = crypto.createHash("sha256").update(baselineSql).digest("hex");

        await client.query(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
        await client.query(`
          CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
            id SERIAL PRIMARY KEY,
            hash text NOT NULL,
            created_at bigint
          )
        `);
        await client.query(
          `INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)`,
          [hash, baseline.when]
        );
        console.log(`Baselined existing database with ${baseline.tag}.`);
      }
    } finally {
      client.release();
    }

    await applyPendingMigrations(pool);
    console.log("Database migrations applied successfully.");
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
