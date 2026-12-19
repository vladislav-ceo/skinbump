ALTER TABLE project_credentials DROP CONSTRAINT project_credentials_scope_check,
  ADD CONSTRAINT project_credentials_scope_check CHECK (scope IN ('ingest', 'report', 'config'));

CREATE TABLE control_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  digest text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE staff_project_access (
  staff_id uuid NOT NULL REFERENCES control_staff,
  project_id text NOT NULL REFERENCES projects,
  role text NOT NULL CHECK (role IN ('viewer', 'operator')),
  PRIMARY KEY (staff_id, project_id)
);

ALTER TABLE control_sessions ADD COLUMN staff_id uuid REFERENCES control_staff;
ALTER TABLE control_audit ADD COLUMN actor_id uuid REFERENCES control_staff,
  ADD COLUMN action_key uuid,
  ADD CONSTRAINT control_action_once UNIQUE (project_id, action_key);

CREATE TABLE payment_methods (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('mir', 'sbp', 'crypto')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_payment_methods (
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  method_id text NOT NULL REFERENCES payment_methods,
  enabled boolean NOT NULL,
  priority smallint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, environment, method_id)
);

INSERT INTO payment_methods (id, name, kind) VALUES ('mir', 'Карты МИР', 'mir'), ('sbp', 'СБП', 'sbp'), ('crypto', 'Crypto', 'crypto');
INSERT INTO project_payment_methods (project_id, environment, method_id, enabled, priority) VALUES
  ('skinbump', 'sandbox', 'mir', true, 0), ('skinbump', 'sandbox', 'sbp', true, 1), ('skinbump', 'sandbox', 'crypto', true, 2);

CREATE INDEX project_event_log_order ON project_events (environment, received_at DESC, project_id, event_id);
