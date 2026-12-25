-- SQLite's generalized schema-edit procedure requires writable_schema, a schema
-- version change, disabling writable_schema, and a final integrity check:
-- https://www.sqlite.org/lang_altertable.html#otheralter
PRAGMA writable_schema = ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    'CHECK (provider_type IN (''elevenlabs'', ''deepinfra'', ''assemblyai'', ''local''))',
    'CHECK (provider_type IN (''elevenlabs'', ''deepinfra'', ''assemblyai'', ''tingwu'', ''local''))'
)
WHERE type = 'table'
  AND name = 'asr_provider_profiles'
  AND instr(
      sql,
      'CHECK (provider_type IN (''elevenlabs'', ''deepinfra'', ''assemblyai'', ''local''))'
  ) > 0;

PRAGMA writable_schema = OFF;
PRAGMA schema_version = 10022;

INSERT OR IGNORE INTO asr_provider_profiles(
    builtin_key, provider_type, display_name, base_url, selected_model,
    enabled, adapter_status, capabilities_json, active_for_tasks_json,
    created_at, updated_at
) VALUES (
    'tingwu', 'tingwu', 'Alibaba Tongyi Tingwu / 通义听悟',
    'https://tingwu.cn-beijing.aliyuncs.com', 'tingwu-offline-2023-09-30',
    0, 'available',
    '["transcription","word_timestamps","segment_timestamps","speaker_diarization"]',
    '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
);

PRAGMA integrity_check;
PRAGMA optimize;
