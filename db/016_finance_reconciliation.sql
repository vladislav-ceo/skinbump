CREATE INDEX deposits_confirmed_by_time ON deposits (brand_id, (COALESCE(reviewed_at, created_at)))
  WHERE state IN ('succeeded', 'refunded');
CREATE INDEX deposits_refunded_by_time ON deposits (brand_id, refunded_at) WHERE state = 'refunded';
CREATE INDEX deposit_finance_event_by_payment ON analytics_events (brand_id, name, (payload->>'deposit_id'))
  WHERE name IN ('deposit_succeeded', 'deposit_refunded');
