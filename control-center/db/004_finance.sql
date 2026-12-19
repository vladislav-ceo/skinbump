ALTER TABLE project_credentials DROP CONSTRAINT project_credentials_scope_check,
  ADD CONSTRAINT project_credentials_scope_check CHECK (scope IN ('ingest', 'report', 'config', 'finance'));

CREATE TABLE finance_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  reference text,
  spent_on date NOT NULL,
  category text NOT NULL CHECK (category IN ('traffic', 'payment_fee', 'other')),
  source text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  note text NOT NULL DEFAULT '',
  reverses_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, environment, reference),
  UNIQUE (project_id, environment, id),
  FOREIGN KEY (project_id, environment, reverses_id) REFERENCES finance_expenses (project_id, environment, id),
  CHECK ((reference IS NULL) = (reverses_id IS NOT NULL))
);

CREATE INDEX finance_expenses_by_date ON finance_expenses (environment, spent_on DESC, project_id, id);
CREATE INDEX finance_expenses_by_project ON finance_expenses (project_id, environment, spent_on DESC, id);
CREATE INDEX project_finance_event_period ON project_events (environment, project_id, occurred_at DESC, event_id)
  WHERE event_type IN ('payment.completed', 'payment.refunded', 'deposit.first');
