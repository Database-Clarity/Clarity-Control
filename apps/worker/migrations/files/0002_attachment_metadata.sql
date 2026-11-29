ALTER TABLE files ADD COLUMN upload_key TEXT;
ALTER TABLE files ADD COLUMN name TEXT CHECK(length(name) <= 120);
ALTER TABLE files ADD COLUMN note TEXT CHECK(length(note) <= 500);
CREATE UNIQUE INDEX files_upload_key ON files(report_id,upload_key) WHERE upload_key IS NOT NULL;
CREATE TRIGGER files_upload_removed AFTER DELETE ON files
WHEN OLD.upload_key IS NOT NULL BEGIN
 INSERT OR IGNORE INTO limits VALUES('removed:'||OLD.report_id||':'||OLD.upload_key,1,1,OLD.created_at+600);
END;
