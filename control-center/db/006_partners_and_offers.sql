CREATE TABLE partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  status text NOT NULL CHECK (status IN ('active', 'paused', 'disabled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE partner_projects (
  partner_id uuid NOT NULL REFERENCES partners,
  project_id text NOT NULL REFERENCES projects,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (partner_id, project_id)
);
CREATE INDEX partner_projects_by_project ON partner_projects (project_id, partner_id) WHERE enabled;

CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL REFERENCES projects,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  status text NOT NULL CHECK (status IN ('active', 'paused', 'disabled')),
  terms jsonb NOT NULL CHECK (jsonb_typeof(terms) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (id, project_id)
);
CREATE INDEX offers_by_environment ON offers (environment, project_id, name, id);

CREATE TABLE partner_offers (
  offer_id uuid NOT NULL,
  project_id text NOT NULL,
  partner_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  terms jsonb CHECK (jsonb_typeof(terms) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (offer_id, partner_id),
  FOREIGN KEY (offer_id, project_id) REFERENCES offers (id, project_id),
  FOREIGN KEY (partner_id, project_id) REFERENCES partner_projects (partner_id, project_id)
);
CREATE INDEX partner_offers_by_project ON partner_offers (partner_id, project_id);
