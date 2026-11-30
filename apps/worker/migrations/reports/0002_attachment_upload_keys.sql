ALTER TABLE reports ADD COLUMN file_upload_keys TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(file_upload_keys));
ALTER TABLE reports ADD COLUMN files_cleanup INTEGER NOT NULL DEFAULT 0;
CREATE INDEX reports_files_cleanup ON reports(id) WHERE files_cleanup=1;
CREATE INDEX events_report_action ON events(report_id,action,at);
