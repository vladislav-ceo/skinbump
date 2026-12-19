CREATE TABLE projects (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  name text NOT NULL,
  game text NOT NULL,
  offer_url text,
  operations_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  scope text NOT NULL CHECK (scope IN ('ingest', 'report')),
  name text NOT NULL,
  digest text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE control_sessions (
  digest text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE TABLE project_events (
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  event_id text NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id text,
  transaction_id text,
  click_id text,
  amount_minor bigint CHECK (amount_minor >= 0),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  attribution jsonb NOT NULL DEFAULT '{}',
  data jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (project_id, environment, event_id)
);

CREATE INDEX project_events_by_date ON project_events (environment, occurred_at DESC, project_id, event_id);
CREATE INDEX project_events_by_project ON project_events (project_id, environment, occurred_at DESC, event_id);
CREATE UNIQUE INDEX project_events_by_payment ON project_events (project_id, environment, event_type, transaction_id)
  WHERE transaction_id IS NOT NULL AND event_type IN ('payment.created', 'payment.completed', 'payment.failed', 'payment.refunded', 'deposit.first', 'deposit.repeat');
CREATE UNIQUE INDEX project_events_first_deposit ON project_events (project_id, environment, user_id)
  WHERE event_type = 'deposit.first' AND user_id IS NOT NULL;

CREATE TABLE control_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL REFERENCES projects,
  action text NOT NULL,
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO projects (id, name, game, offer_url, operations_url) VALUES
  ('skinbump', 'SkinBump', 'Rust', 'http://127.0.0.1:3100/', 'http://localhost:3101/admin'),
  ('sandbox-lab', 'Sandbox Lab', 'Тестовый продукт', NULL, NULL);
