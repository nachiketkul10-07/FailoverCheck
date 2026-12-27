-- Migration 0004: Explicit upload_token for race-safe artifact replacement rollback
-- and acceptance_token for single-transaction atomic invitation consumption.

ALTER TABLE report_artifacts ADD COLUMN upload_token TEXT NOT NULL DEFAULT '';
ALTER TABLE invitations ADD COLUMN acceptance_token TEXT;
