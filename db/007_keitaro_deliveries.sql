ALTER TABLE event_deliveries DROP CONSTRAINT event_deliveries_destination_check,
  ADD CONSTRAINT event_deliveries_destination_check CHECK (destination IN ('ads', 'analytics', 'keitaro'));
