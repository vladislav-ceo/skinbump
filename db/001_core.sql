CREATE TABLE brands (
  id text PRIMARY KEY,
  label text NOT NULL,
  game text NOT NULL
);

CREATE TABLE users (
  brand_id text NOT NULL REFERENCES brands,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  role text NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
  attribution jsonb NOT NULL DEFAULT '{}',
  banned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id)
);
CREATE UNIQUE INDEX one_demo_admin_per_brand ON users (brand_id) WHERE role = 'admin';

CREATE TABLE sessions (
  digest text PRIMARY KEY,
  brand_id text NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);

CREATE TABLE wallets (
  brand_id text NOT NULL,
  user_id uuid NOT NULL,
  balance integer NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 1000000000),
  PRIMARY KEY (brand_id, user_id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);

CREATE TABLE coins_ledger (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('deposit', 'refund', 'sell', 'bonus')),
  amount integer NOT NULL CHECK (amount <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  reference_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES wallets,
  UNIQUE (brand_id, kind, reference_id),
  CHECK ((kind = 'refund' AND amount < 0) OR (kind <> 'refund' AND amount > 0))
);
CREATE INDEX ledger_by_user ON coins_ledger (brand_id, user_id, created_at DESC);

CREATE TABLE items (
  brand_id text NOT NULL REFERENCES brands,
  id text NOT NULL,
  label text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('component', 'armor', 'tool', 'relic')),
  tier smallint NOT NULL CHECK (tier BETWEEN 1 AND 5),
  price integer NOT NULL CHECK (price BETWEEN 1 AND 10000000),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id)
);

CREATE TABLE inventory (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  item_id text NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'owned' CHECK (state IN ('owned', 'sold', 'spent')),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users,
  FOREIGN KEY (brand_id, item_id) REFERENCES items,
  UNIQUE (brand_id, id, user_id)
);
CREATE INDEX inventory_owned ON inventory (brand_id, user_id) WHERE state = 'owned';

CREATE TABLE rounds (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  source_id uuid NOT NULL,
  target_id text NOT NULL,
  source_label text NOT NULL,
  target_label text NOT NULL,
  source_price integer NOT NULL CHECK (source_price > 0),
  target_price integer NOT NULL CHECK (target_price > source_price),
  source_tier smallint NOT NULL CHECK (source_tier BETWEEN 1 AND 5),
  target_tier smallint NOT NULL CHECK (target_tier BETWEEN source_tier AND 5),
  chance_bp integer NOT NULL CHECK (chance_bp BETWEEN 1 AND 9999),
  roll_bp integer NOT NULL CHECK (roll_bp BETWEEN 0 AND 9999),
  version text NOT NULL,
  won boolean GENERATED ALWAYS AS (roll_bp < chance_bp) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, source_id, user_id) REFERENCES inventory (brand_id, id, user_id),
  FOREIGN KEY (brand_id, target_id) REFERENCES items,
  UNIQUE (brand_id, source_id)
);
CREATE INDEX rounds_by_user ON rounds (brand_id, user_id, created_at DESC);

CREATE TABLE deposits (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  provider text NOT NULL,
  country text NOT NULL,
  currency text NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  coins integer NOT NULL CHECK (coins > 0),
  state text NOT NULL CHECK (state IN ('succeeded', 'failed', 'cancelled', 'refunded')),
  is_first boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz,
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users,
  CHECK ((state = 'refunded') = (refunded_at IS NOT NULL)),
  CHECK (NOT is_first OR state IN ('succeeded', 'refunded'))
);
CREATE INDEX deposits_by_user ON deposits (brand_id, user_id, created_at DESC);
CREATE UNIQUE INDEX one_ftd_per_user ON deposits (brand_id, user_id) WHERE is_first;

CREATE TABLE audit_log (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  target_id uuid,
  action text NOT NULL,
  reason text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, actor_id) REFERENCES users,
  FOREIGN KEY (brand_id, target_id) REFERENCES users
);

CREATE TABLE action_receipts (
  brand_id text NOT NULL,
  user_id uuid NOT NULL,
  action_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (brand_id, user_id, action_key),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);

CREATE TABLE analytics_events (
  brand_id text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);
CREATE INDEX analytics_by_name ON analytics_events (brand_id, name, created_at DESC);

CREATE TABLE event_deliveries (
  brand_id text NOT NULL,
  event_id uuid NOT NULL,
  destination text NOT NULL CHECK (destination IN ('ads', 'analytics')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retry', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  claim_id uuid,
  sent_at timestamptz,
  last_error text,
  PRIMARY KEY (brand_id, event_id, destination),
  FOREIGN KEY (brand_id, event_id) REFERENCES analytics_events
);
CREATE INDEX deliveries_ready ON event_deliveries (destination, available_at) WHERE status IN ('pending', 'retry');
