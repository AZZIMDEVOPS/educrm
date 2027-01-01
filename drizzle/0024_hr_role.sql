-- HR Dashboard: adds the dedicated HR Officer role.
-- Standalone migration because PostgreSQL requires a new enum value to commit before use.

ALTER TYPE "user_role" ADD VALUE IF NOT EXISTS 'hr_officer';
