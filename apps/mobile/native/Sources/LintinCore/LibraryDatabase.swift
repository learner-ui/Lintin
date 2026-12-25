import Foundation
import GRDB

public enum LibraryDatabaseError: Error { case sqlite(Int32), unsupportedVersion(Int), invalidInput }

/// A repository facade confined to its caller's actor/serial queue. Services share the writer,
/// not this facade. A scoped GRDB connection never escapes its synchronous queue closure.
public final class LibraryDatabase {
    let writer: NativeDatabaseWriter
    private var scopedConnection: Database?
    let audioRoot: URL

    public init(url: URL, writer suppliedWriter: NativeDatabaseWriter? = nil) throws {
        guard url.isFileURL else { throw LibraryDatabaseError.invalidInput }
        let writer = try suppliedWriter ?? NativeDatabaseWriter(url: url)
        guard writer.url == url.standardizedFileURL.resolvingSymlinksInPath() else {
            throw LibraryDatabaseError.invalidInput
        }
        self.writer = writer
        audioRoot = url.deletingLastPathComponent().appendingPathComponent("podcasts")
        // All historical migrations run under one writer transaction. Failure keeps the old schema.
        try transaction {
            let versionRows = try query("PRAGMA user_version")
            guard let rawVersion = versionRows.first?[0], let version = Int(rawVersion) else {
                throw LibraryDatabaseError.invalidInput
            }
            guard version <= 47 else { throw LibraryDatabaseError.unsupportedVersion(version) }
            if version == 0 {
                try transaction {
                    try execute("CREATE TABLE podcasts(id INTEGER PRIMARY KEY, feed_url TEXT NOT NULL UNIQUE, title TEXT NOT NULL, artwork_url TEXT, subscribed INTEGER NOT NULL DEFAULT 1 CHECK(subscribed IN (0,1)))")
                    try execute("CREATE TABLE episodes(id INTEGER PRIMARY KEY, podcast_id INTEGER NOT NULL REFERENCES podcasts(id), guid TEXT NOT NULL, title TEXT NOT NULL, audio_url TEXT, artwork_url TEXT, duration REAL CHECK(duration IS NULL OR duration > 0), UNIQUE(podcast_id,guid))")
                    try execute("CREATE TABLE playback(episode_id INTEGER PRIMARY KEY REFERENCES episodes(id), position REAL NOT NULL CHECK(position >= 0), updated_at REAL NOT NULL)")
                    try execute("PRAGMA user_version=1")
                }
            }
            if version < 2 {
                try transaction {
                    try execute("ALTER TABLE podcasts ADD COLUMN etag TEXT")
                    try execute("ALTER TABLE podcasts ADD COLUMN last_modified TEXT")
                    try execute("ALTER TABLE podcasts ADD COLUMN last_refresh_at REAL")
                    try execute("PRAGMA user_version=2")
                }
            }
            if version < 3 {
                try transaction {
                    try execute("CREATE TABLE playback_queue(position INTEGER PRIMARY KEY CHECK(position >= 0), episode_id INTEGER NOT NULL UNIQUE REFERENCES episodes(id))")
                    try execute("CREATE TABLE playback_session(id INTEGER PRIMARY KEY CHECK(id=1), current_episode_id INTEGER REFERENCES episodes(id))")
                    try execute("INSERT INTO playback_session(id) VALUES(1)")
                    try execute("PRAGMA user_version=3")
                }
            }
            if version < 4 {
                try transaction {
                    try execute("ALTER TABLE playback_session ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0)")
                    try execute("PRAGMA user_version=4")
                }
            }
            if version < 5 {
                try transaction {
                    try execute("""
                        CREATE TABLE downloads(
                            episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                            attempt TEXT NOT NULL UNIQUE,
                            source_url TEXT NOT NULL,
                            state TEXT NOT NULL CHECK(state IN ('DOWNLOADING','DOWNLOADED','FAILED','STREAM_ONLY')),
                            received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(received_bytes >= 0),
                            expected_bytes INTEGER CHECK(expected_bytes IS NULL OR expected_bytes > 0),
                            updated_at REAL NOT NULL,
                            error_code TEXT
                        )
                        """)
                    try execute("PRAGMA user_version=5")
                }
            }
            if version < 6 {
                try transaction {
                    try execute("CREATE TABLE download_revision(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0)")
                    try execute("INSERT INTO download_revision(id) VALUES(1)")
                    for event in ["INSERT", "UPDATE", "DELETE"] {
                        try execute("CREATE TRIGGER downloads_revision_\(event.lowercased()) AFTER \(event) ON downloads BEGIN UPDATE download_revision SET revision=revision+1 WHERE id=1; END")
                    }
                    try execute("PRAGMA user_version=6")
                }
            }
            if version < 7 {
                try transaction {
                    try execute("""
                        CREATE TABLE provider_profiles(
                            id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('llm','asr')),
                            provider TEXT NOT NULL, name TEXT NOT NULL, base_url TEXT NOT NULL, model TEXT NOT NULL,
                            enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL CHECK(revision > 0),
                            secret_account TEXT UNIQUE
                        )
                        """)
                    try execute("CREATE TABLE provider_secret_cleanup(account TEXT PRIMARY KEY)")
                    try execute("PRAGMA user_version=7")
                }
            }
            if version < 8 { try migrateASRStorage() }
            if version < 9 {
                try transaction {
                    try execute("""
                        CREATE TABLE IF NOT EXISTS imported_audio(
                            episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                            attempt TEXT NOT NULL UNIQUE,
                            byte_count INTEGER NOT NULL CHECK(byte_count > 0)
                        )
                        """)
                    try execute("PRAGMA user_version=9")
                }
            }
            if version < 10 {
                try transaction {
                    try execute("ALTER TABLE episodes ADD COLUMN published_at TEXT")
                    try execute("ALTER TABLE episodes ADD COLUMN description TEXT")
                    try execute("PRAGMA user_version=10")
                }
            }
            if version < 11 { try migrateLibraryUserState() }
            if version < 12 { try migrateEpisodeLists() }
            if version < 13 { try migrateAudioImportMetadata() }
            if version < 14 { try migrateFeedImports() }
            if version < 15 { try migrateDownloadRemovals() }
            if version < 16 { try migrateDownloadPublications() }
            if version < 17 { try migrateAudioImportPublications() }
            if version < 18 { try migrateImportedAudioRemovals() }
            if version < 19 { try migrateAIContent() }
            if version < 20 { try migrateKnowledgeCapabilities() }
            if version < 21 { try migrateKnowledgeSteps() }
            if version < 22 { try migrateTranscriptCleanup() }
            if version < 23 { try migrateEpisodeChatHistory() }
            if version < 24 { try migrateEpisodeAnswerRuns() }
            if version < 25 { try migrateTranscriptSearch() }
            if version < 26 { try migrateLibraryAsk() }
            if version < 27 { try migrateSavedListMetadata() }
            if version < 28 { try migratePodcastListMembers() }
            if version < 29 { try migratePodcastStars() }
            if version < 30 { try migratePodcastDetail() }
            if version < 31 { try migrateClips() }
            if version < 32 { try migrateDiscovery() }
            if version < 33 { try migrateEpisodeTranslations() }
            if version < 34 { try migrateProviderModes() }
            if version < 35 { try migratePublicationDates() }
            if version < 36 { try migrateKnowledgeEditConcurrency() }
            if version < 37 { try migrateFollowedCatalogMembership() }
            if version < 38 { try migrateEpisodeWebpageURLs() }
            if version < 39 { try migrateSavedListNames() }
            if version < 40 { try migrateTranscriptReading() }
            if version < 41 { try migrateFailedKnowledgeCheckpoints() }
            if version < 42 { try migrateKnowledgeCorrectionIdentity() }
            if version < 43 { try migrateKnowledgeSubmissionBoundary() }
            if version < 44 { try migrateEpisodeProcessing() }
            if version < 45 { try migrateCatalogHistory() }
            if version < 46 { try migrateYouTubeDiscovery() }
            if version < 47 { try migrateSecurePodcastArtwork() }
        }
    }

    func transaction(_ body: () throws -> Void) throws {
        do {
            if let connection = scopedConnection {
                try connection.inSavepoint { try body(); return .commit }
            } else {
                try writer.queue.write { connection in
                    scopedConnection = connection
                    defer { scopedConnection = nil }
                    try body()
                }
            }
        } catch let error as DatabaseError {
            throw LibraryDatabaseError.sqlite(error.resultCode.rawValue)
        }
    }

    private func withConnection<T>(_ operation: (Database) throws -> T) throws -> T {
        do {
            if let scopedConnection { return try operation(scopedConnection) }
            return try writer.queue.writeWithoutTransaction(operation)
        } catch let error as DatabaseError {
            // Preserve the established error boundary; GRDB diagnostics can include SQL and bindings.
            throw LibraryDatabaseError.sqlite(error.resultCode.rawValue)
        }
    }

    func execute(_ sql: String, _ values: [String?] = []) throws {
        try withConnection { try $0.execute(sql: sql, arguments: StatementArguments(values)) }
    }

    func query(_ sql: String, _ values: [String?] = []) throws -> [[String?]] {
        try withConnection { db in
            try Row.fetchAll(db, sql: sql, arguments: StatementArguments(values)).map { row in
                try row.databaseValues.map { value in
                    switch value.storage {
                    case .null: return nil
                    case let .int64(number): return String(number)
                    case let .double(number): return String(number)
                    case let .string(text): return text
                    case let .blob(data):
                        guard let text = String(data: data, encoding: .utf8) else { throw LibraryDatabaseError.invalidInput }
                        return text
                    }
                }
            }
        }
    }
}
