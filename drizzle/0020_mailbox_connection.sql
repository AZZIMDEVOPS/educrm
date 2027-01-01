-- Milestone 6b-4 add-on: Super-Admin-configured admissions mailbox connection
-- Secrets are stored encrypted with FILE_ENCRYPTION_KEY (AES-256-GCM) and never returned to clients.

CREATE TABLE IF NOT EXISTS "mailbox_connections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "key" text NOT NULL DEFAULT 'primary',
  "provider" text NOT NULL DEFAULT 'none',
  "mailbox_address" text,
  "imap_host" text,
  "imap_port" integer,
  "smtp_host" text,
  "smtp_port" integer,
  "password_encrypted" text,
  "google_client_id" text,
  "google_client_secret_encrypted" text,
  "google_refresh_token_encrypted" text,
  "google_access_token_encrypted" text,
  "google_token_expires_at" timestamp with time zone,
  "google_connected_email" text,
  "microsoft_tenant_id" text,
  "microsoft_client_id" text,
  "microsoft_client_secret_encrypted" text,
  "last_tested_at" timestamp with time zone,
  "last_test_ok" boolean,
  "last_test_error" text,
  "updated_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mailbox_connections_key_unique" ON "mailbox_connections" ("key");
