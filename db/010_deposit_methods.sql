ALTER TABLE deposits
  ADD COLUMN method text CHECK (method IN ('mir', 'sbp', 'crypto')),
  ADD COLUMN provider_payment_id text CHECK (btrim(provider_payment_id) <> '');

ALTER TABLE deposits DROP CONSTRAINT deposits_state_check;
ALTER TABLE deposits ADD CONSTRAINT deposits_state_check
  CHECK (state IN ('pending', 'succeeded', 'failed', 'cancelled', 'refunded'));

CREATE UNIQUE INDEX deposits_by_provider_payment
  ON deposits (brand_id, provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
