ALTER TABLE notes ADD COLUMN source_json TEXT
  CHECK(source_json IS NULL OR (json_valid(source_json) AND json_type(source_json) = 'object'));

DROP TRIGGER notes_public_insert;
DROP TRIGGER notes_public_update;
DROP TRIGGER notes_public_delete;

CREATE TRIGGER notes_public_insert AFTER INSERT ON notes BEGIN
  UPDATE reports SET public_anchors=(
    SELECT json_group_array(json_object(
      'n',n,'category',category,'rev',rev,'start',start,'end',end,
      'variant',json_extract(source_json,'$.variant'),
      'viewed_hash',json_extract(source_json,'$.viewed_hash')
    ))
    FROM (SELECT n,category,rev,start,end,source_json FROM notes
          WHERE report_id=NEW.report_id ORDER BY n)
  ) WHERE id=NEW.report_id;
END;

CREATE TRIGGER notes_public_update AFTER UPDATE OF n,report_id,category,rev,start,end,source_json ON notes BEGIN
  UPDATE reports SET public_anchors=(
    SELECT json_group_array(json_object(
      'n',n,'category',category,'rev',rev,'start',start,'end',end,
      'variant',json_extract(source_json,'$.variant'),
      'viewed_hash',json_extract(source_json,'$.viewed_hash')
    ))
    FROM (SELECT n,category,rev,start,end,source_json FROM notes
          WHERE report_id=reports.id ORDER BY n)
  ) WHERE id IN (OLD.report_id,NEW.report_id);
END;

CREATE TRIGGER notes_public_delete AFTER DELETE ON notes BEGIN
  UPDATE reports SET public_anchors=(
    SELECT json_group_array(json_object(
      'n',n,'category',category,'rev',rev,'start',start,'end',end,
      'variant',json_extract(source_json,'$.variant'),
      'viewed_hash',json_extract(source_json,'$.viewed_hash')
    ))
    FROM (SELECT n,category,rev,start,end,source_json FROM notes
          WHERE report_id=OLD.report_id ORDER BY n)
  ) WHERE id=OLD.report_id;
END;
