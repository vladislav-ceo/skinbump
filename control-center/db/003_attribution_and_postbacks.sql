ALTER TABLE project_events ADD COLUMN first_touch jsonb;

CREATE TABLE project_clicks (
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  click_id text NOT NULL,
  user_id text,
  landed_at timestamptz NOT NULL,
  landing_path text NOT NULL,
  attribution jsonb NOT NULL,
  PRIMARY KEY (project_id, environment, click_id)
);
CREATE INDEX project_clicks_by_time ON project_clicks (environment, landed_at DESC, project_id, click_id);
CREATE INDEX project_clicks_by_user ON project_clicks (project_id, environment, user_id, landed_at DESC) WHERE user_id IS NOT NULL;

CREATE TABLE conversion_rules (
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  code text NOT NULL CHECK (code IN ('reg', 'ftd', 'rd', 'refund')),
  version integer NOT NULL CHECK (version > 0),
  event_type text NOT NULL,
  attribution_model text NOT NULL CHECK (attribution_model IN ('first_touch', 'last_non_direct')),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, environment, code, version)
);

CREATE FUNCTION seed_conversion_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO conversion_rules (project_id, environment, code, version, event_type, attribution_model)
    SELECT NEW.id, environment, code, 1, event_type, 'last_non_direct'
    FROM (VALUES ('sandbox'), ('production')) environments(environment)
    CROSS JOIN (VALUES ('reg', 'user.registered'), ('ftd', 'deposit.first'), ('rd', 'deposit.repeat'), ('refund', 'payment.refunded')) codes(code, event_type);
  RETURN NEW;
END;
$$;

INSERT INTO conversion_rules (project_id, environment, code, version, event_type, attribution_model)
  SELECT id, environment, code, 1, event_type, 'last_non_direct' FROM projects
  CROSS JOIN (VALUES ('sandbox'), ('production')) environments(environment)
  CROSS JOIN (VALUES ('reg', 'user.registered'), ('ftd', 'deposit.first'), ('rd', 'deposit.repeat'), ('refund', 'payment.refunded')) codes(code, event_type);
CREATE TRIGGER new_project_conversion_rules AFTER INSERT ON projects FOR EACH ROW EXECUTE FUNCTION seed_conversion_rules();

CREATE TABLE project_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL,
  environment text NOT NULL,
  code text NOT NULL,
  rule_version integer NOT NULL,
  event_id text NOT NULL,
  fact_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  click_id text,
  attribution jsonb NOT NULL,
  transaction_id text,
  amount_minor bigint,
  currency text,
  UNIQUE (project_id, environment, code, fact_key),
  FOREIGN KEY (project_id, environment, event_id) REFERENCES project_events,
  FOREIGN KEY (project_id, environment, code, rule_version) REFERENCES conversion_rules
);
CREATE INDEX project_conversions_by_time ON project_conversions (environment, occurred_at DESC, project_id, id);

INSERT INTO project_conversions
  (project_id, environment, code, rule_version, event_id, fact_key, occurred_at, click_id, attribution, transaction_id, amount_minor, currency)
  SELECT e.project_id, e.environment, r.code, r.version, e.event_id,
    COALESCE(CASE WHEN r.code IN ('reg', 'ftd') THEN e.user_id ELSE e.transaction_id END, e.event_id),
    e.occurred_at, e.click_id, e.attribution, e.transaction_id, e.amount_minor, e.currency
  FROM project_events e JOIN conversion_rules r ON (r.project_id, r.environment, r.event_type) = (e.project_id, e.environment, e.event_type)
  ORDER BY e.occurred_at, e.event_id ON CONFLICT DO NOTHING;

CREATE TABLE postback_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  name text NOT NULL,
  target text NOT NULL,
  conversion_code text NOT NULL CHECK (conversion_code IN ('reg', 'ftd', 'rd', 'refund')),
  source text NOT NULL DEFAULT '',
  include_amount boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (project_id, environment, target, conversion_code, source)
);

CREATE TABLE postback_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id uuid NOT NULL REFERENCES postback_routes,
  conversion_id uuid NOT NULL REFERENCES project_conversions,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retry', 'sent', 'failed')),
  available_at timestamptz NOT NULL DEFAULT now(),
  claim_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  attempts_cycle integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (route_id, conversion_id)
);
CREATE INDEX postback_deliveries_ready ON postback_deliveries (available_at, id) WHERE status IN ('pending', 'retry');

CREATE TABLE postback_attempts (
  delivery_id uuid NOT NULL REFERENCES postback_deliveries,
  sequence integer NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  http_status integer,
  error text,
  PRIMARY KEY (delivery_id, sequence)
);
