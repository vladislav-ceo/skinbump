ALTER TABLE event_deliveries ADD COLUMN last_attempt_at timestamptz;
UPDATE event_deliveries SET last_attempt_at = sent_at WHERE sent_at IS NOT NULL;

CREATE UNIQUE INDEX first_deposit_event_by_payment
  ON analytics_events (brand_id, (payload ->> 'deposit_id')) WHERE name = 'first_deposit';
