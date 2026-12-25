UPDATE asr_provider_profiles
SET adapter_status = 'available',
    selected_model = CASE
        WHEN selected_model = '' OR selected_model = 'best' THEN 'universal-3-5-pro'
        ELSE selected_model
    END,
    capabilities_json = '["transcription","word_timestamps","segment_timestamps","speaker_diarization"]',
    updated_at = CURRENT_TIMESTAMP
WHERE builtin_key = 'assemblyai'
  AND provider_type = 'assemblyai';

PRAGMA optimize;
