-- AI drafting (spec section 4). account_id is an HMAC of the GitHub id under a key derived from
-- AI_KEY_SECRET (not SESSION_SECRET). ct is AES-GCM ciphertext of the key entry with additional
-- data "account_id:id", so a row cannot move to another account. At most 10 rows per account.
CREATE TABLE user_ai_keys (
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  iv TEXT NOT NULL,
  ct TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (account_id, id)
);
-- Relay call caps per account: the current UTC hour and day buckets and their counts.
CREATE TABLE ai_usage (
  account_id TEXT PRIMARY KEY,
  hour INTEGER NOT NULL,
  hour_count INTEGER NOT NULL,
  day INTEGER NOT NULL,
  day_count INTEGER NOT NULL
);
