ALTER TABLE project_events ADD COLUMN touch_id text;
ALTER TABLE project_clicks ADD COLUMN visitor_click_id text;

CREATE TABLE project_click_identities (
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  user_id text NOT NULL,
  click_id text NOT NULL,
  PRIMARY KEY (project_id, environment, user_id)
);

INSERT INTO project_click_identities (project_id, environment, user_id, click_id)
SELECT DISTINCT ON (project_id, environment, user_id) project_id, environment, user_id, click_id
FROM (
  SELECT project_id, environment, user_id, click_id, landed_at AS first_seen, 0 AS priority
  FROM project_clicks WHERE user_id IS NOT NULL
  UNION ALL
  SELECT project_id, environment, user_id, COALESCE(first_touch->>'click_id', click_id), occurred_at, 1
  FROM project_events WHERE user_id IS NOT NULL AND (first_touch IS NOT NULL OR click_id IS NOT NULL)
    AND event_type NOT IN ('traffic.clicked', 'traffic.linked')
) candidates
ORDER BY project_id, environment, user_id, priority, first_seen, click_id;

CREATE INDEX project_conversions_by_event ON project_conversions (project_id, environment, event_id);
