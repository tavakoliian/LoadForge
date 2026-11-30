CREATE TABLE IF NOT EXISTS design_snapshots (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
  design jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
