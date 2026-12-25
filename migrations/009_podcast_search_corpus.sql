PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS search_corpora (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('LIBRARY', 'PUBLIC')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO search_corpora(slug, name, scope, enabled, created_at, updated_at)
VALUES
    ('library', '我的资料库', 'LIBRARY', 1,
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('public', '发现播客', 'PUBLIC', 1,
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE IF NOT EXISTS corpus_episode_memberships (
    corpus_id INTEGER NOT NULL REFERENCES search_corpora(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    discovery_source TEXT NOT NULL DEFAULT 'existing',
    processing_policy TEXT NOT NULL DEFAULT 'on_demand'
        CHECK (processing_policy IN ('metadata_only', 'on_demand', 'eager')),
    processing_status TEXT NOT NULL DEFAULT 'CATALOGED'
        CHECK (processing_status IN (
            'CATALOGED', 'QUEUED', 'PROCESSING', 'SEARCHABLE', 'FAILED', 'STALE'
        )),
    added_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    searchable_at TEXT,
    error_message TEXT,
    PRIMARY KEY(corpus_id, episode_id)
);

INSERT OR IGNORE INTO corpus_episode_memberships(
    corpus_id, episode_id, discovery_source, processing_policy,
    processing_status, added_at, last_seen_at, searchable_at
)
SELECT
    corpus.id,
    episode.id,
    'existing',
    'on_demand',
    CASE
        WHEN EXISTS(SELECT 1 FROM segments segment WHERE segment.episode_id = episode.id)
            THEN 'SEARCHABLE'
        ELSE 'CATALOGED'
    END,
    episode.created_at,
    episode.updated_at,
    CASE
        WHEN EXISTS(SELECT 1 FROM segments segment WHERE segment.episode_id = episode.id)
            THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ELSE NULL
    END
FROM episodes episode
JOIN search_corpora corpus ON corpus.slug = 'library';

CREATE TABLE IF NOT EXISTS feed_sync_states (
    podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE', 'RUNNING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'STALE')),
    etag TEXT,
    last_modified TEXT,
    last_checked_at TEXT,
    last_success_at TEXT,
    next_check_at TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    updated_at TEXT NOT NULL
);

ALTER TABLE processing_jobs ADD COLUMN parent_job_id TEXT REFERENCES processing_jobs(id);
ALTER TABLE processing_jobs ADD COLUMN stage TEXT NOT NULL DEFAULT 'UNSPECIFIED';
ALTER TABLE processing_jobs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE processing_jobs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE processing_jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 100;
ALTER TABLE processing_jobs ADD COLUMN available_at TEXT;
ALTER TABLE processing_jobs ADD COLUMN lease_owner TEXT;
ALTER TABLE processing_jobs ADD COLUMN lease_expires_at TEXT;
ALTER TABLE processing_jobs ADD COLUMN heartbeat_at TEXT;
ALTER TABLE processing_jobs ADD COLUMN input_fingerprint TEXT;
ALTER TABLE processing_jobs ADD COLUMN updated_at TEXT;

UPDATE processing_jobs
SET stage = CASE WHEN stage = 'UNSPECIFIED' THEN kind ELSE stage END,
    available_at = COALESCE(available_at, created_at),
    updated_at = COALESCE(updated_at, created_at);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_queue
ON processing_jobs(status, available_at, priority, created_at);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_parent
ON processing_jobs(parent_job_id, created_at);

CREATE INDEX IF NOT EXISTS idx_corpus_memberships_status
ON corpus_episode_memberships(corpus_id, processing_status, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_feed_sync_due
ON feed_sync_states(status, next_check_at);

CREATE TABLE IF NOT EXISTS transcript_chunks (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    source_segment_id INTEGER UNIQUE REFERENCES segments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    start_seconds REAL NOT NULL CHECK (start_seconds >= 0),
    end_seconds REAL NOT NULL CHECK (end_seconds > start_seconds),
    speaker TEXT,
    text TEXT NOT NULL CHECK (length(trim(text)) > 0),
    source_layer TEXT NOT NULL
        CHECK (source_layer IN ('raw', 'corrected', 'readable')),
    content_fingerprint TEXT,
    index_version TEXT NOT NULL,
    embedding_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (embedding_status IN ('PENDING', 'INDEXED', 'FAILED', 'STALE')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(episode_id, source_layer, position)
);

INSERT OR IGNORE INTO transcript_chunks(
    episode_id, source_segment_id, position, start_seconds, end_seconds,
    speaker, text, source_layer, index_version, created_at, updated_at
)
SELECT
    segment.episode_id,
    segment.id,
    (
        SELECT COUNT(*) - 1
        FROM segments prior
        WHERE prior.episode_id = segment.episode_id AND prior.id <= segment.id
    ),
    segment.start_seconds,
    segment.end_seconds,
    segment.speaker,
    segment.text,
    'raw',
    'raw-segment-v1',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM segments segment;

CREATE INDEX IF NOT EXISTS idx_transcript_chunks_episode_layer_time
ON transcript_chunks(episode_id, source_layer, start_seconds);

CREATE INDEX IF NOT EXISTS idx_transcript_chunks_embedding
ON transcript_chunks(embedding_status, source_layer, updated_at);

CREATE VIRTUAL TABLE IF NOT EXISTS transcript_chunk_search USING fts5(
    text,
    content='transcript_chunks',
    content_rowid='id',
    tokenize='trigram'
);

INSERT INTO transcript_chunk_search(transcript_chunk_search) VALUES ('rebuild');

CREATE TRIGGER IF NOT EXISTS transcript_chunk_search_insert
AFTER INSERT ON transcript_chunks BEGIN
    INSERT INTO transcript_chunk_search(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS transcript_chunk_search_delete
AFTER DELETE ON transcript_chunks BEGIN
    INSERT INTO transcript_chunk_search(transcript_chunk_search, rowid, text)
    VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS transcript_chunk_search_update
AFTER UPDATE OF text ON transcript_chunks BEGIN
    INSERT INTO transcript_chunk_search(transcript_chunk_search, rowid, text)
    VALUES ('delete', old.id, old.text);
    INSERT INTO transcript_chunk_search(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS segments_raw_chunk_insert
AFTER INSERT ON segments BEGIN
    INSERT OR REPLACE INTO transcript_chunks(
        episode_id, source_segment_id, position, start_seconds, end_seconds,
        speaker, text, source_layer, index_version, created_at, updated_at
    ) VALUES (
        new.episode_id,
        new.id,
        (
            SELECT COUNT(*) - 1
            FROM segments prior
            WHERE prior.episode_id = new.episode_id AND prior.id <= new.id
        ),
        new.start_seconds,
        new.end_seconds,
        new.speaker,
        new.text,
        'raw',
        'raw-segment-v1',
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    );
    UPDATE corpus_episode_memberships
    SET processing_status = 'SEARCHABLE',
        searchable_at = COALESCE(searchable_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        error_message = NULL,
        last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE episode_id = new.episode_id;
END;

CREATE TRIGGER IF NOT EXISTS segments_raw_chunk_update
AFTER UPDATE OF start_seconds, end_seconds, speaker, text ON segments BEGIN
    UPDATE transcript_chunks
    SET start_seconds = new.start_seconds,
        end_seconds = new.end_seconds,
        speaker = new.speaker,
        text = new.text,
        content_fingerprint = NULL,
        embedding_status = 'STALE',
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE source_segment_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS segments_raw_chunk_delete
AFTER DELETE ON segments BEGIN
    DELETE FROM transcript_chunks WHERE source_segment_id = old.id;
    UPDATE corpus_episode_memberships
    SET processing_status = CASE
            WHEN EXISTS(
                SELECT 1 FROM transcript_chunks chunk
                WHERE chunk.episode_id = old.episode_id
            ) THEN 'SEARCHABLE'
            ELSE 'CATALOGED'
        END,
        searchable_at = CASE
            WHEN EXISTS(
                SELECT 1 FROM transcript_chunks chunk
                WHERE chunk.episode_id = old.episode_id
            ) THEN searchable_at
            ELSE NULL
        END,
        last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE episode_id = old.episode_id;
END;

CREATE TABLE IF NOT EXISTS retrieval_runs (
    id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    normalized_query TEXT NOT NULL,
    corpus_id INTEGER NOT NULL REFERENCES search_corpora(id),
    episode_id INTEGER REFERENCES episodes(id) ON DELETE SET NULL,
    mode TEXT NOT NULL CHECK (mode IN ('EPISODE', 'LIBRARY', 'DISCOVER')),
    status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
    requested_limit INTEGER NOT NULL,
    candidate_limit INTEGER NOT NULL,
    retrieval_mode TEXT NOT NULL,
    semantic_ran INTEGER NOT NULL DEFAULT 0 CHECK (semantic_ran IN (0, 1)),
    reranker_ran INTEGER NOT NULL DEFAULT 0 CHECK (reranker_ran IN (0, 1)),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    latency_ms INTEGER,
    error_message TEXT,
    metadata_json TEXT
);

CREATE TABLE IF NOT EXISTS retrieval_candidates (
    run_id TEXT NOT NULL REFERENCES retrieval_runs(id) ON DELETE CASCADE,
    candidate_order INTEGER NOT NULL,
    chunk_id INTEGER REFERENCES transcript_chunks(id) ON DELETE SET NULL,
    episode_id INTEGER REFERENCES episodes(id) ON DELETE SET NULL,
    podcast_id INTEGER REFERENCES podcasts(id) ON DELETE SET NULL,
    podcast_title TEXT NOT NULL,
    episode_title TEXT NOT NULL,
    start_seconds REAL NOT NULL,
    end_seconds REAL NOT NULL,
    speaker TEXT,
    text TEXT NOT NULL,
    source_layer TEXT NOT NULL,
    lexical_score REAL,
    semantic_score REAL,
    rerank_score REAL,
    final_score REAL NOT NULL,
    final_rank INTEGER,
    selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
    selection_reason TEXT,
    PRIMARY KEY(run_id, candidate_order)
);

CREATE INDEX IF NOT EXISTS idx_retrieval_runs_started
ON retrieval_runs(started_at DESC, status);

CREATE INDEX IF NOT EXISTS idx_retrieval_candidates_selected
ON retrieval_candidates(run_id, selected, final_rank);

ALTER TABLE ai_runs
ADD COLUMN retrieval_run_id TEXT REFERENCES retrieval_runs(id);

CREATE INDEX IF NOT EXISTS idx_ai_runs_retrieval
ON ai_runs(retrieval_run_id);

PRAGMA optimize;
