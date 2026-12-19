CREATE TABLE player_identities (
  brand_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('demo', 'google', 'steam')),
  subject text NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (brand_id, provider, subject),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);
CREATE INDEX player_identities_by_user ON player_identities (brand_id, user_id);

CREATE TABLE player_login_attempts (
  brand_id text NOT NULL REFERENCES brands,
  state_digest text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google', 'steam')),
  data jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (brand_id, state_digest)
);
CREATE INDEX player_login_attempts_expiry ON player_login_attempts (expires_at);

ALTER TABLE deposits ADD COLUMN reviewed_at timestamptz;
CREATE INDEX deposits_pending_review ON deposits (brand_id, created_at DESC)
  WHERE provider = 'sandbox' AND state = 'pending';
