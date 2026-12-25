import Foundation

extension LibraryDatabase {
    /// Public discovery (desktop `discovery/*`): catalog membership separate from the user's Library,
    /// auditable chart snapshots, rule-based collections and durable refresh state.
    func migrateDiscovery() throws {
        if try !query("PRAGMA table_info(podcasts)").contains(where: { $0[1] == "language" }) {
            try execute("ALTER TABLE podcasts ADD COLUMN language TEXT")
        }
        // Desktop `public` corpus memberships. Metadata-only discovery never implies Library membership.
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_public_podcasts(
                podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id),
                discovery_source TEXT NOT NULL, first_seen_at TEXT NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_public_episodes(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                discovery_source TEXT NOT NULL, first_seen_at TEXT NOT NULL
            )
            """)
        // Explicit public RSS imports (`public_feed_episodes`) are part of the same public corpus.
        try execute("""
            CREATE VIEW IF NOT EXISTS public_corpus_episodes AS
                SELECT episode_id, discovery_source FROM discovery_public_episodes
                UNION ALL
                SELECT episode_id, 'rss' FROM public_feed_episodes
                WHERE episode_id NOT IN (SELECT episode_id FROM discovery_public_episodes)
            """)
        try execute("""
            CREATE VIEW IF NOT EXISTS public_corpus_podcasts AS
                SELECT podcast_id FROM discovery_public_podcasts
                UNION
                SELECT e.podcast_id FROM public_feed_episodes f JOIN episodes e ON e.id=f.episode_id
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_snapshots(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL, storefront TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind='POPULAR_PODCASTS'), source_url TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status='SUCCEEDED'), fetched_at TEXT NOT NULL, expires_at TEXT,
                item_count INTEGER NOT NULL CHECK(item_count>0), failure_count INTEGER NOT NULL CHECK(failure_count>=0)
            )
            """)
        try execute("CREATE INDEX IF NOT EXISTS discovery_snapshot_source ON discovery_snapshots(kind,provider,storefront,fetched_at)")
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_podcast_rankings(
                snapshot_id INTEGER NOT NULL REFERENCES discovery_snapshots(id) ON DELETE CASCADE,
                position INTEGER NOT NULL CHECK(position>0), podcast_id INTEGER NOT NULL REFERENCES podcasts(id),
                external_id TEXT NOT NULL, categories_json TEXT NOT NULL, provider_score REAL,
                PRIMARY KEY(snapshot_id,position)
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_snapshot_failures(
                snapshot_id INTEGER NOT NULL REFERENCES discovery_snapshots(id) ON DELETE CASCADE,
                external_id TEXT NOT NULL, title TEXT NOT NULL, error_message TEXT NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_collections(
                id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64), name TEXT NOT NULL CHECK(length(name)>0),
                description TEXT, image_url TEXT, curator_name TEXT, selection_basis TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0, is_published INTEGER NOT NULL DEFAULT 1 CHECK(is_published IN (0,1)),
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_collection_episodes(
                collection_id TEXT NOT NULL REFERENCES discovery_collections(id) ON DELETE CASCADE,
                episode_id INTEGER NOT NULL REFERENCES episodes(id), position INTEGER NOT NULL CHECK(position>0),
                added_at TEXT NOT NULL, PRIMARY KEY(collection_id,episode_id), UNIQUE(collection_id,position)
            )
            """)
        // Apple Lookup results are stable; caching them keeps later refreshes to the chart and feeds.
        try execute("""
            CREATE TABLE IF NOT EXISTS apple_podcast_resolutions(
                collection_id TEXT PRIMARY KEY CHECK(collection_id GLOB '[0-9]*'), feed_url TEXT NOT NULL,
                title TEXT NOT NULL, author TEXT, resolved_at REAL NOT NULL
            )
            """)
        // Conditional-GET validators for discovery only; Library refresh validators stay on `podcasts`.
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_feed_validators(
                feed_url TEXT PRIMARY KEY, etag TEXT, last_modified TEXT, checked_at REAL NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_refresh_state(
                source_key TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed')),
                failures INTEGER NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 10), last_attempt REAL,
                next_attempt REAL NOT NULL, revision TEXT, error_type TEXT
            )
            """)
        try execute("PRAGMA user_version=32")
    }
}
