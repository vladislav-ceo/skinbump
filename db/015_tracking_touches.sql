ALTER TABLE analytics_events ALTER COLUMN user_id DROP NOT NULL;

CREATE TABLE traffic_touches (
  brand_id text NOT NULL REFERENCES brands,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  visitor_digest text NOT NULL,
  navigation_id uuid NOT NULL,
  user_id uuid,
  landing_path text NOT NULL,
  attribution jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (brand_id, id),
  UNIQUE (brand_id, visitor_digest, navigation_id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);

CREATE INDEX traffic_touches_by_user ON traffic_touches (brand_id, user_id, occurred_at, id) WHERE user_id IS NOT NULL;
CREATE INDEX pending_deposit_event_by_payment ON analytics_events (brand_id, (payload->>'deposit_id')) WHERE name = 'deposit_pending';
