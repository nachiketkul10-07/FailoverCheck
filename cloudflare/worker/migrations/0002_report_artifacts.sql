-- Migration 0002: Bounded D1 fallback storage for report artifacts when R2 is not bound
-- (enables 100% no-card Cloudflare Free deployments without R2 billing onboarding).

CREATE TABLE IF NOT EXISTS report_artifacts (
  r2_key TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('json', 'html', 'junit')),
  content_type TEXT NOT NULL,
  body_text TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_report_artifacts_team ON report_artifacts(team_id, job_id);
