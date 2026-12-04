-- CounselEd D1 schema — the final state of the Space build's
-- migrations, as one file. Apply once to a fresh database:
--   wrangler d1 execute counseled --remote --file d1/schema.sql
--
-- Privacy shape, by design: there is no table for conversation text.
-- The server keeps aggregate counters per Chicago day, category counts
-- (topic / theme / form-answer enums), and per-session pacing state.
-- A shared snapshot is minimized the same way: when a visitor opts in
-- to share one, only its aggregate fields (topic / usefulness enums
-- and the shared count) are kept — the snapshot's words never reach
-- the server, so there is no snapshot table at all.

CREATE TABLE daily_counters (
  day TEXT PRIMARY KEY,
  visits INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  plans INTEGER NOT NULL DEFAULT 0,
  counsel_replies INTEGER NOT NULL DEFAULT 0,
  useful_yes INTEGER NOT NULL DEFAULT 0,
  useful_partly INTEGER NOT NULL DEFAULT 0,
  useful_no INTEGER NOT NULL DEFAULT 0,
  snapshots_shared INTEGER NOT NULL DEFAULT 0,
  forms_submitted INTEGER NOT NULL DEFAULT 0,
  searches INTEGER NOT NULL DEFAULT 0
);

-- Enum-only tallies: category is one of "topic" | "confusion_theme" |
-- "who" | "region" | "came_with" | "purpose" | "stage" | "next_step";
-- value is the enum member.
CREATE TABLE category_counts (
  category TEXT NOT NULL,
  value TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (category, value)
);

-- Per-session pacing: fair-use speed limit and the once-per-session
-- plan flag. Holds no message content.
CREATE TABLE session_pacing (
  session_id TEXT PRIMARY KEY,
  last_reply_at INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  plan_counted INTEGER NOT NULL DEFAULT 0
);
