ALTER TABLE deposits ADD COLUMN method_id text, ADD COLUMN method_name text;

CREATE TABLE payment_method_snapshots (
  brand_id text NOT NULL REFERENCES brands,
  project_id text NOT NULL,
  environment text NOT NULL,
  methods jsonb NOT NULL CHECK (jsonb_typeof(methods) = 'array'),
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (brand_id, project_id, environment)
);
