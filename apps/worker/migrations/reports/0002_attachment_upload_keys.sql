ALTER TABLE reports ADD COLUMN file_upload_keys TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(file_upload_keys));
CREATE INDEX events_report_action ON events(report_id,action,at);
