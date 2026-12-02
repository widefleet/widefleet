CREATE TABLE team (
  id text PRIMARY KEY,
  name text NOT NULL,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  member_count integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL,
  updated_at timestamp
);
--> statement-breakpoint
CREATE INDEX team_organization_idx ON team (organization_id);
--> statement-breakpoint
CREATE TABLE team_member (
  id text PRIMARY KEY,
  team_id text NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  membership_key text UNIQUE,
  created_at timestamp
);
--> statement-breakpoint
CREATE INDEX team_member_team_idx ON team_member (team_id);
--> statement-breakpoint
CREATE INDEX team_member_user_idx ON team_member (user_id);
--> statement-breakpoint
ALTER TABLE session ADD COLUMN active_team_id text;
--> statement-breakpoint
ALTER TABLE invitation ADD COLUMN team_id text;
