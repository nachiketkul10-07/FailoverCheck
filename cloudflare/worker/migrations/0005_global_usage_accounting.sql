-- Migration 0005: Application-level global usage accounting for un-scoped OAuth/session
-- and pre-team-creation D1 writes without attributing them to a specific team_id.

CREATE TABLE IF NOT EXISTS global_usage_counters (
  period_day TEXT PRIMARY KEY,
  worker_requests INTEGER NOT NULL DEFAULT 0,
  d1_writes INTEGER NOT NULL DEFAULT 0
);
