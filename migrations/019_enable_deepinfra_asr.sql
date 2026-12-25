UPDATE asr_provider_profiles
SET adapter_status = 'available',
    capabilities_json = '["transcription","word_timestamps","segment_timestamps"]',
    updated_at = CURRENT_TIMESTAMP
WHERE builtin_key = 'deepinfra'
  AND provider_type = 'deepinfra';

PRAGMA optimize;
