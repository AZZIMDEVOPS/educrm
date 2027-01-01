import "./load-env";
import { Pool } from "pg";
import { buildPgPoolConfig, resolveDatabaseUrl } from "./index";

/**
 * Applies database-level invariants that cannot be bypassed by application code:
 * 1. audit_logs is strictly append-only (AUD-02).
 * 2. consents is strictly append-only (DPA-01).
 * 3. applications.first_channel, first_source_id, first_source_label are immutable (CAP-12).
 */
async function applyTriggers() {
  const pool = new Pool(buildPgPoolConfig(resolveDatabaseUrl(true)));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(`
      CREATE OR REPLACE FUNCTION prevent_mutation()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SET search_path = ''
      AS $$
      BEGIN
        RAISE EXCEPTION 'Table % is append-only and cannot be modified or deleted', TG_TABLE_NAME;
      END;
      $$;
    `);

    await client.query(`
      DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
      CREATE TRIGGER trg_audit_logs_append_only
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION prevent_mutation();
    `);

    await client.query(`
      DROP TRIGGER IF EXISTS trg_consents_append_only ON consents;
      CREATE TRIGGER trg_consents_append_only
        BEFORE UPDATE OR DELETE ON consents
        FOR EACH ROW EXECUTE FUNCTION prevent_mutation();
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION prevent_first_source_overwrite()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SET search_path = ''
      AS $$
      BEGIN
        IF NEW.first_channel IS DISTINCT FROM OLD.first_channel
           OR NEW.first_source_id IS DISTINCT FROM OLD.first_source_id
           OR NEW.first_source_label IS DISTINCT FROM OLD.first_source_label THEN
          RAISE EXCEPTION 'An application''s first source cannot be overwritten';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);

    await client.query(`
      DROP TRIGGER IF EXISTS trg_applications_first_source_immutable ON applications;
      CREATE TRIGGER trg_applications_first_source_immutable
        BEFORE UPDATE ON applications
        FOR EACH ROW EXECUTE FUNCTION prevent_first_source_overwrite();
    `);

    await client.query("COMMIT");
    console.log("Database triggers applied successfully.");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

applyTriggers().catch((err) => {
  console.error("Failed to apply triggers:", err);
  process.exit(1);
});
