ALTER TABLE event_deliveries DROP CONSTRAINT event_deliveries_destination_check,
  ADD CONSTRAINT event_deliveries_destination_check CHECK (destination IN ('ads', 'analytics', 'keitaro', 'control_center'));

CREATE TABLE control_center_sources (
  brand_id text PRIMARY KEY REFERENCES brands
);

CREATE FUNCTION enqueue_control_center_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO event_deliveries (brand_id, event_id, destination)
    SELECT NEW.brand_id, NEW.id, 'control_center' FROM control_center_sources WHERE brand_id = NEW.brand_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER analytics_event_to_control_center AFTER INSERT ON analytics_events
  FOR EACH ROW EXECUTE FUNCTION enqueue_control_center_event();
