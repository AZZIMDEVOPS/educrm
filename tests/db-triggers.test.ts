import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pool } from "../src/db";

after(async () => {
  await pool.end();
});

test("audit_logs table rejects UPDATE and DELETE via PostgreSQL trigger", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO audit_logs (action, entity_type, entity_id)
       VALUES ('test.trigger_check', 'test', '1')
       RETURNING id`
    );
    const id = inserted.rows[0].id;

    await client.query("SAVEPOINT sp_update");
    await assert.rejects(
      client.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [id]),
      /append-only/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_update");

    await client.query("SAVEPOINT sp_delete");
    await assert.rejects(
      client.query(`DELETE FROM audit_logs WHERE id = $1`, [id]),
      /append-only/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_delete");

    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});

test("consents table rejects UPDATE and DELETE via PostgreSQL trigger", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const fam = await client.query<{ id: string }>(
      `INSERT INTO families (display_name) VALUES ('Trigger Test Family') RETURNING id`
    );
    const guard = await client.query<{ id: string }>(
      `INSERT INTO guardians (family_id, name, phone_primary)
       VALUES ($1, 'Test Guardian', '+254700000999') RETURNING id`,
      [fam.rows[0].id]
    );
    const consent = await client.query<{ id: string }>(
      `INSERT INTO consents (guardian_id, purpose, channel, wording_version, wording_text, action)
       VALUES ($1, 'admissions_service', 'telephone', 'v1', 'Test wording', 'given')
       RETURNING id`,
      [guard.rows[0].id]
    );
    const id = consent.rows[0].id;

    await client.query("SAVEPOINT sp_c_update");
    await assert.rejects(
      client.query(`UPDATE consents SET action = 'withdrawn' WHERE id = $1`, [id]),
      /append-only/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_c_update");

    await client.query("SAVEPOINT sp_c_delete");
    await assert.rejects(
      client.query(`DELETE FROM consents WHERE id = $1`, [id]),
      /append-only/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_c_delete");

    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});

test("applications table prevents overwriting first_channel or first_source_label while allowing stage updates", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sec = await client.query<{ id: string }>(`SELECT id FROM sections LIMIT 1`);
    const grade = await client.query<{ id: string }>(`SELECT id FROM grades LIMIT 1`);
    const intake = await client.query<{ id: string }>(`SELECT id FROM intakes LIMIT 1`);
    assert.ok(sec.rows[0] && grade.rows[0] && intake.rows[0], "Seed data must exist");

    const fam = await client.query<{ id: string }>(
      `INSERT INTO families (display_name) VALUES ('Source Trigger Family') RETURNING id`
    );
    const child = await client.query<{ id: string }>(
      `INSERT INTO children (family_id, name) VALUES ($1, 'Amani Test') RETURNING id`,
      [fam.rows[0].id]
    );
    const app = await client.query<{ id: string }>(
      `INSERT INTO applications (
         reference, family_id, child_id, section_id, grade_id, intake_id,
         first_channel, first_source_label
       ) VALUES ($1, $2, $3, $4, $5, $6, 'open_day', 'Open day — Nov 2026')
       RETURNING id`,
      [
        `MEC-TEST-${Date.now()}`,
        fam.rows[0].id,
        child.rows[0].id,
        sec.rows[0].id,
        grade.rows[0].id,
        intake.rows[0].id,
      ]
    );
    const appId = app.rows[0].id;

    // Overwriting first_channel must fail
    await client.query("SAVEPOINT sp_app_chan");
    await assert.rejects(
      client.query(`UPDATE applications SET first_channel = 'email' WHERE id = $1`, [appId]),
      /first source cannot be overwritten/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_app_chan");

    // Overwriting first_source_label must fail
    await client.query("SAVEPOINT sp_app_label");
    await assert.rejects(
      client.query(
        `UPDATE applications SET first_source_label = 'Website form' WHERE id = $1`,
        [appId]
      ),
      /first source cannot be overwritten/i
    );
    await client.query("ROLLBACK TO SAVEPOINT sp_app_label");

    // Updating stage must succeed
    await client.query(`UPDATE applications SET stage = 'contacted' WHERE id = $1`, [appId]);

    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});

test("seed script refuses --with-test-users in production environment", () => {
  assert.throws(
    () => {
      execFileSync("npx", ["tsx", "src/db/seed.ts", "--with-test-users"], {
        env: {
          ...process.env,
          NODE_ENV: "production",
          APP_URL: "https://staging.mecone.ac.ke",
        },
        stdio: "pipe",
        shell: process.platform === "win32",
      });
    },
    (err: unknown) => {
      const stderr = String((err as { stderr?: Buffer })?.stderr ?? "");
      return /Refusing to create made-up test accounts outside local development/i.test(stderr);
    }
  );
});
