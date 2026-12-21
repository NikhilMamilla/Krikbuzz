CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id         text PRIMARY KEY,
  title      text NOT NULL,
  team_a     text NOT NULL,
  team_b     text NOT NULL,
  status     text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'finished')),
  round      int NOT NULL DEFAULT 1,
  innings    int NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
  last_seq   int NOT NULL DEFAULT 0,
  sim_state  jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE balls (
  id               bigserial PRIMARY KEY,
  match_id         text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  seq              int NOT NULL CHECK (seq > 0),
  round            int NOT NULL,
  innings          int NOT NULL CHECK (innings IN (1, 2)),
  over_idx         int NOT NULL CHECK (over_idx >= 0),
  ball_in_over     int NOT NULL CHECK (ball_in_over BETWEEN 0 AND 6),
  legal            boolean NOT NULL,
  batter           text NOT NULL,
  bowler           text NOT NULL,
  runs_bat         int NOT NULL DEFAULT 0 CHECK (runs_bat >= 0),
  extra_type       text CHECK (extra_type IN ('wide', 'no_ball', 'bye', 'leg_bye')),
  extra_runs       int NOT NULL DEFAULT 0 CHECK (extra_runs >= 0),
  total_runs       int NOT NULL CHECK (total_runs >= 0),
  wicket_kind      text,
  dismissed        text,
  inn_runs         int NOT NULL CHECK (inn_runs >= 0),
  inn_wickets      int NOT NULL CHECK (inn_wickets BETWEEN 0 AND 10),
  inn_legal_balls  int NOT NULL CHECK (inn_legal_balls >= 0),
  commentary       text,
  commentary_source text CHECK (commentary_source IN ('template', 'ai')),
  ts               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq),
  CHECK (total_runs = runs_bat + extra_runs),
  CHECK ((wicket_kind IS NULL) = (dismissed IS NULL))
);
CREATE INDEX balls_match_over_idx ON balls (match_id, round, innings, over_idx);

CREATE TABLE predictions (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  match_id   text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  round      int NOT NULL,
  innings    int NOT NULL CHECK (innings IN (1, 2)),
  over_idx   int NOT NULL CHECK (over_idx BETWEEN 0 AND 19),
  bucket     text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points     int,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, round, innings, over_idx)
);
CREATE INDEX predictions_match_settled_idx ON predictions (match_id, settled_at);

CREATE TABLE chat_messages (
  id         bigserial PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_match_id_idx ON chat_messages (match_id, id);

CREATE TABLE innings_summaries (
  match_id   text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  round      int NOT NULL,
  innings    int NOT NULL CHECK (innings IN (1, 2)),
  highlights jsonb NOT NULL,
  source     text NOT NULL CHECK (source IN ('template', 'ai')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, round, innings)
);

CREATE TABLE push_subscriptions (
  id         bigserial PRIMARY KEY,
  user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  keys       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
