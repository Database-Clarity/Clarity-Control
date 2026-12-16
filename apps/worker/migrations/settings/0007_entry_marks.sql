-- Entry marks, their types, and the shared Compendium decisions (formerly config/marks.json on
-- editor-data). Plain text: the team reads them through the Worker; signed-out visitors get only
-- the decisions' entry and kind. `by_id` is a GitHub user id, `at` an ISO timestamp, and `seq`
-- keeps the order things were added in (AUTOINCREMENT: a page cursor never meets a reused one).
CREATE TABLE mark_types (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  -- The label in lower case (JavaScript's, not SQLite's ASCII-only one): labels are unique by it.
  label_key TEXT NOT NULL UNIQUE,
  colour TEXT NOT NULL,
  -- JSON { roles?, languages? }. NULL or an absent list means all of them; an empty one nobody.
  scope TEXT,
  by_id INTEGER NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE entry_marks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  hash INTEGER NOT NULL,
  type TEXT NOT NULL,
  note TEXT,
  by_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (hash, type)
);
CREATE INDEX entry_marks_type ON entry_marks (type);
CREATE TABLE compendium_decisions (
  hash INTEGER PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  by_id INTEGER NOT NULL,
  at TEXT NOT NULL
);
-- Append-only: one row per mark, type, or decision changed, written in the same batch as the
-- change. `type` is the mark type, or a decision's kind. `old` is the JSON of what was replaced or removed; NULL when there was nothing.
CREATE TABLE marks_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  by_id INTEGER NOT NULL,
  by_login TEXT NOT NULL,
  action TEXT NOT NULL,
  hash INTEGER,
  type TEXT,
  old TEXT
);
