-- Previous channel history dropped missing videos newer than the oldest search
-- seed. Re-scan those source cursors once; retain all episodes and user state.
UPDATE podcast_catalog_history
SET source_offset=0, pending_json='[]', status='unknown', terminal_status='exhausted',
    checked_at=NULL, error_message=NULL
WHERE source_kind='youtube';
