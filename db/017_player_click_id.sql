ALTER TABLE users ADD COLUMN click_id uuid;

UPDATE users u SET click_id = COALESCE((
  SELECT t.id FROM traffic_touches t WHERE t.brand_id = u.brand_id AND t.user_id = u.id
  ORDER BY t.occurred_at, t.id LIMIT 1
), u.id) WHERE u.role = 'player';

CREATE UNIQUE INDEX users_by_click_id ON users (brand_id, click_id) WHERE click_id IS NOT NULL;

CREATE INDEX traffic_touches_by_visitor ON traffic_touches (brand_id, visitor_digest, occurred_at, id);
