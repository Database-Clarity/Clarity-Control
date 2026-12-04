-- AI proposal archive (spec 13 Q2, S6): the owner's draft/final pairs for later reviewed
-- style-guide updates. Plain text (public-data-derived); account_id is the same HMAC of the
-- GitHub id under AI_KEY_SECRET as user_ai_keys. Only the owner's GitHub id may write rows.
-- The hourly cron deletes rows older than 180 days. Rotating AI_KEY_SECRET must ALSO empty this
-- table (spec section 4): old account ids would otherwise keep readable drafts behind.
CREATE TABLE ai_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  entry_hash INTEGER NOT NULL,
  language TEXT NOT NULL,
  model TEXT NOT NULL,
  guide_sha TEXT NOT NULL,
  proposed TEXT NOT NULL,
  saved TEXT NOT NULL,
  changes TEXT NOT NULL,
  note TEXT NOT NULL,
  created INTEGER NOT NULL
);
-- The daily row cap per account, and the 180-day sweep by created time.
CREATE INDEX ai_proposals_account_created ON ai_proposals (account_id, created);
CREATE INDEX ai_proposals_created ON ai_proposals (created);
