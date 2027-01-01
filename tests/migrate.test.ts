import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "crypto";
import fs from "fs";
import { Client } from "pg";
import { readMigrationFiles } from "drizzle-orm/migrator";

const adminUrl =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/mec_one_test";
const migrations = readMigrationFiles({ migrationsFolder: "drizzle" });

/** Runs `body` against a new empty database, which is always dropped afterwards. */
async function withEmptyDatabase(body: (url: string, client: Client) => Promise<void>) {
  const name = `mec_one_migrate_${crypto.randomBytes(5).toString("hex")}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await body(url.toString(), client);
    } finally {
      await client.end();
    }
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
}

function runMigrate(url: string) {
  const res = spawnSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], {
    env: { ...process.env, DATABASE_URL: url },
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
}

async function appliedHashes(client: Client): Promise<string[]> {
  const res = await client.query<{ hash: string }>(
    `SELECT hash FROM drizzle.__drizzle_migrations ORDER BY created_at, id`
  );
  return res.rows.map((r) => r.hash);
}

test("A brand-new empty database can be set up, and running it again changes nothing", async () => {
  await withEmptyDatabase(async (url, client) => {
    runMigrate(url);
    assert.deepEqual(await appliedHashes(client), migrations.map((m) => m.hash));
    runMigrate(url);
    assert.equal((await appliedHashes(client)).length, migrations.length);
  });
});

test("A database part-way through carries on without repeating or losing anything", async () => {
  await withEmptyDatabase(async (url, client) => {
    // As left by the previous migrator: everything up to 0006 applied and recorded.
    await client.query(`CREATE SCHEMA drizzle`);
    await client.query(
      `CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`
    );
    for (const m of migrations.slice(0, 7)) {
      for (const statement of m.sql) await client.query(statement);
      await client.query(
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
        [m.hash, m.folderMillis]
      );
    }
    await client.query(`INSERT INTO families (display_name) VALUES ('Made-up family')`);

    runMigrate(url);
    assert.deepEqual(await appliedHashes(client), migrations.map((m) => m.hash));
    const kept = await client.query(`SELECT 1 FROM families WHERE display_name = 'Made-up family'`);
    assert.equal(kept.rowCount, 1);
  });
});

test("Every migration file is listed in the journal", () => {
  const files = fs.readdirSync("drizzle").filter((f) => f.endsWith(".sql"));
  assert.equal(files.length, migrations.length);
});
