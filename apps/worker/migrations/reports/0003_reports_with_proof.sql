CREATE INDEX reports_with_proof ON reports(owner_hash,lang,status,category,trust) WHERE files_count > 0 OR CASE WHEN json_valid(links) THEN json_array_length(links) > 0 ELSE 0 END;
