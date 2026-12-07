-- The tables Fleetwise uses. The server creates them when it starts; running this again is safe.
-- Each record keeps its form fields in "data". Separate columns are for links and permissions.

CREATE TABLE IF NOT EXISTS stations (
  name text PRIMARY KEY,
  position bigserial
);

CREATE TABLE IF NOT EXISTS users (
  username text PRIMARY KEY,
  password_hash text NOT NULL, -- Scrambled; the real password is never saved.
  role text NOT NULL CHECK (role IN ('admin', 'station')),
  station text REFERENCES stations(name) ON DELETE CASCADE,
  CHECK ((role = 'station') = (station IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, -- The browser holds the real token; we keep only its fingerprint.
  username text NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS vehicles (
  id text PRIMARY KEY,
  station text NOT NULL,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS repairs (
  id text PRIMARY KEY,
  vehicle_id text NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

-- Photos are kept apart so the dashboard does not download every picture.
CREATE TABLE IF NOT EXISTS photos (
  repair_id text NOT NULL REFERENCES repairs(id) ON DELETE CASCADE,
  kind text NOT NULL,
  mime text NOT NULL,
  bytes bytea NOT NULL,
  PRIMARY KEY (repair_id, kind)
);

CREATE TABLE IF NOT EXISTS feedback (
  id text PRIMARY KEY,
  station text NOT NULL REFERENCES stations(name) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS report_requests (
  id text PRIMARY KEY,
  station text NOT NULL REFERENCES stations(name) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS maintenance_schedules (
  id text PRIMARY KEY,
  vehicle_id text NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS maintenance_history (
  id text PRIMARY KEY,
  vehicle_id text NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS maintenance_predictions (
  id text PRIMARY KEY,
  vehicle_id text NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS generated_reports (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  position bigserial
);

-- Manuals the administrator adds for the assistant, cut into short passages it can search.
CREATE TABLE IF NOT EXISTS guide_documents (
  id text PRIMARY KEY,
  title text NOT NULL,
  position bigserial
);

CREATE TABLE IF NOT EXISTS guide_passages (
  document_id text NOT NULL REFERENCES guide_documents(id) ON DELETE CASCADE,
  page integer,
  text text NOT NULL,
  position bigserial
);

-- This number goes up on every change, so browsers can ask "is there anything new?"
CREATE TABLE IF NOT EXISTS change_counter (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  version bigint NOT NULL
);
INSERT INTO change_counter (version) VALUES (1) ON CONFLICT DO NOTHING;
