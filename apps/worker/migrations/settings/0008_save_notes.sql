-- One row per save that the page was told is safe to close, until its outcome is known and seen.
-- account_id is the same opaque HMAC id as user_settings. No tooltip text is kept: `keys` is a JSON
-- list of tooltip hashes and global ids (as text), and `more` counts the ones a very large save
-- leaves out of it. `browser` is a random id that browser made for itself: its drafts are there.
-- `ended` is NULL while the outcome is not known, then 'changed' (somebody else saved the same
-- text first), 'failed', or 'lost' (it stopped without a sure outcome, and the data has no trace of
-- it). `reason` says why, where that is known. A save that landed deletes its row. Rows go after 30
-- days at the latest.
CREATE TABLE save_notes (
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  at INTEGER NOT NULL,
  keys TEXT NOT NULL,
  more INTEGER NOT NULL,
  browser TEXT,
  ended TEXT,
  reason TEXT,
  PRIMARY KEY (account_id, id)
) WITHOUT ROWID;
