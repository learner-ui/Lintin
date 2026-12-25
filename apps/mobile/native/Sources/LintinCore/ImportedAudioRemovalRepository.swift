import Foundation

/// Public management projection: never exposes paths, recovery tokens or historical byte counts.
public struct ImportedAudioState: Encodable, Sendable {
    public let schemaVersion: Int = 1
    public let episodeID: Int
    public let status: String
    public let bytes: Int64?
}

struct ImportedAudioRemoval {
    let episodeID: Int
    let attempt: String
}

extension LibraryDatabase {
    func importedAudioState(episodeID: Int) throws -> ImportedAudioState {
        let attempt = try importedAudioRemovalAttempt(episodeID: episodeID)
        if let completed = try query("SELECT completed FROM imported_audio_removals WHERE attempt=?", [attempt]).first?[0] {
            return ImportedAudioState(episodeID: episodeID, status: completed == "1" ? "removed" : "removalPending", bytes: nil)
        }
        guard let asset = try availableImportedAudio(episodeID: episodeID) else {
            return ImportedAudioState(episodeID: episodeID, status: "missing", bytes: nil)
        }
        let bytes = try asset.files.byteCount(episodeID: episodeID, attempt: asset.attempt)
        return ImportedAudioState(episodeID: episodeID, status: "available", bytes: bytes)
    }

    func migrateImportedAudioRemovals() throws {
        try execute("""
            CREATE TABLE imported_audio_removals(
                attempt TEXT PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES episodes(id),
                completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1))
            )
            """)
        try execute("PRAGMA user_version=18")
    }

    func importedAudioRemovalAttempt(episodeID: Int) throws -> String {
        guard episodeID > 0, let attempt = try query("SELECT attempt FROM imported_audio WHERE episode_id=?", [String(episodeID)]).first?[0],
              UUID(uuidString: attempt)?.uuidString == attempt else { throw LibraryDatabaseError.invalidInput }
        return attempt
    }

    func hasImportedAudioRemoval(attempt: String) throws -> Bool {
        try !query("SELECT 1 FROM imported_audio_removals WHERE attempt=?", [attempt]).isEmpty
    }

    func prepareImportedAudioRemoval(episodeID: Int, expectedAttempt: String) throws -> ImportedAudioRemoval? {
        var intent: ImportedAudioRemoval?
        try transaction {
            guard try importedAudioRemovalAttempt(episodeID: episodeID) == expectedAttempt else { throw LibraryDatabaseError.invalidInput }
            if try query("SELECT completed FROM imported_audio_removals WHERE attempt=?", [expectedAttempt]).first?[0] == "1" { return }
            try execute("INSERT OR IGNORE INTO imported_audio_removals(attempt,episode_id) VALUES(?,?)", [expectedAttempt,String(episodeID)])
            // No accepted-save payload may later restore this audio. Keep its completed receipt and metadata.
            try clearAudioImportPublication(attempt: expectedAttempt)
            intent = ImportedAudioRemoval(episodeID: episodeID, attempt: expectedAttempt)
        }
        return intent
    }

    func pendingImportedAudioRemovals() throws -> [ImportedAudioRemoval] {
        try query("SELECT episode_id,attempt FROM imported_audio_removals WHERE completed=0 ORDER BY episode_id").map { row in
            guard let id = row[0].flatMap(Int.init), id > 0, let attempt = row[1],
                  UUID(uuidString: attempt)?.uuidString == attempt else { throw LibraryDatabaseError.invalidInput }
            return ImportedAudioRemoval(episodeID: id, attempt: attempt)
        }
    }

    func finishImportedAudioRemoval(_ intent: ImportedAudioRemoval) throws {
        try execute("UPDATE imported_audio_removals SET completed=1 WHERE episode_id=? AND attempt=?",
                    [String(intent.episodeID),intent.attempt])
    }
}
