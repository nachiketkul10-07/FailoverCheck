-- Migration 0003: Add explicit d1_artifact_bytes_stored column to usage_counters
-- so D1-bounded artifact storage is never mislabelled as R2 storage.

ALTER TABLE usage_counters ADD COLUMN d1_artifact_bytes_stored INTEGER NOT NULL DEFAULT 0;
