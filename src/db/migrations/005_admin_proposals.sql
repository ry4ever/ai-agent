-- Migration 005: Persist AI Growth & Optimization Advisor runs and proposals

CREATE TABLE IF NOT EXISTS admin_proposal_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  window_days INT NOT NULL DEFAULT 30,
  focus TEXT,
  generator VARCHAR(32) NOT NULL DEFAULT 'gemini',
  model VARCHAR(64),
  est_cost_usd DOUBLE PRECISION,
  health_score INT,
  executive_summary TEXT NOT NULL,
  key_findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  growth_forecast JSONB NOT NULL DEFAULT '{}'::jsonb,
  metrics_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES admin_proposal_runs(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(40) NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'medium',
  effort VARCHAR(16) NOT NULL DEFAULT 'medium',
  expected_impact TEXT NOT NULL,
  rationale TEXT NOT NULL,
  action_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_endpoints JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'proposed',
  admin_notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_proposal_runs_created ON admin_proposal_runs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_proposals_run_id ON admin_proposals(run_id);
CREATE INDEX IF NOT EXISTS idx_admin_proposals_status ON admin_proposals(status);
