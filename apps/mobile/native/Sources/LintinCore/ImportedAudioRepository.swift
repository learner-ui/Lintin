import Foundation

extension LibraryDatabase {
    func migrateAudioImportMetadata() throws {
        try execute("CREATE TABLE audio_import_metadata(episode_id INTEGER PRIMARY KEY REFERENCES imported_audio(episode_id), keywords TEXT NOT NULL, speakers TEXT NOT NULL)")
        try execute("PRAGMA user_version=13")
    }

    func importedEpisode(attempt: String) throws -> Int? {
        try query("SELECT episode_id FROM imported_audio WHERE attempt=?", [attempt]).first?[0].flatMap(Int.init)
    }

    static let importedFeed = "lintin-local:audio"
    var importedAudioRoot: URL { audioRoot.deletingLastPathComponent().appendingPathComponent("imported-audio") }

    /// Caller owns a transaction and the corresponding managed-file publication.
    func insertImportedAudio(title: String, attempt: String, bytes: Int64, metadata: AudioImportMetadata? = nil) throws -> Int {
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, title.count <= 1000,
              !title.contains("\0"), let uuid = UUID(uuidString: attempt), uuid.uuidString == attempt, bytes > 0 else {
            throw LibraryDatabaseError.invalidInput
        }
        try execute("INSERT INTO podcasts(feed_url,title,subscribed) VALUES(?,?,0) ON CONFLICT(feed_url) DO NOTHING",
                    [Self.importedFeed, "本地音频"])
        guard let podcast = try query("SELECT id FROM podcasts WHERE feed_url=?", [Self.importedFeed]).first?[0] else {
            throw LibraryDatabaseError.invalidInput
        }
        try execute("INSERT INTO episodes(podcast_id,guid,title) VALUES(?,?,?)", [podcast, attempt, title])
        guard let episodeID = try query("SELECT last_insert_rowid()").first?[0].flatMap(Int.init) else {
            throw LibraryDatabaseError.invalidInput
        }
        try execute("INSERT INTO imported_audio(episode_id,attempt,byte_count) VALUES(?,?,?)",
                    [String(episodeID), attempt, String(bytes)])
        if let metadata {
            try execute("UPDATE episodes SET description=? WHERE id=?", [metadata.description, String(episodeID)])
            try execute("INSERT INTO audio_import_metadata(episode_id,keywords,speakers) VALUES(?,?,?)",
                        [String(episodeID), metadata.keywords, metadata.speakers])
        }
        return episodeID
    }

    func availableImportedAudio(episodeID: Int) throws -> ManagedAudioReference? {
        guard let row = try query("SELECT attempt,byte_count FROM imported_audio WHERE episode_id=?", [String(episodeID)]).first,
              let attempt = row[0], let bytes = row[1].flatMap(Int64.init) else { return nil }
        // Preserve imported identity and receipt, but never reopen an explicitly removed asset.
        guard try !hasImportedAudioRemoval(attempt: attempt) else { return nil }
        let files = try ManagedAudioFiles(root: importedAudioRoot)
        // Missing unique source is not silently deleted or advertised as re-downloadable.
        guard (try? files.byteCount(episodeID: episodeID, attempt: attempt)) == bytes else { return nil }
        return ManagedAudioReference(files: files, attempt: attempt)
    }
}
