import Foundation

struct DownloadRemoval: Equatable {
    let episodeID: Int
    let attempt: String
}

extension LibraryDatabase {
    func migrateDownloadRemovals() throws {
        try execute("""
            CREATE TABLE download_removals(
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                attempt TEXT NOT NULL PRIMARY KEY,
                created_at REAL NOT NULL
            )
            """)
        try execute("PRAGMA user_version=15")
    }

    func pendingDownloadRemovals() throws -> [DownloadRemoval] {
        try query("SELECT episode_id,attempt FROM download_removals ORDER BY created_at,attempt").map { row in
            guard let id = row[0].flatMap(Int.init), id > 0, let attempt = row[1],
                  UUID(uuidString: attempt)?.uuidString == attempt else { throw LibraryDatabaseError.invalidInput }
            return DownloadRemoval(episodeID: id, attempt: attempt)
        }
    }

    func hasPendingDownloadRemoval(attempt: String) throws -> Bool {
        try !query("SELECT 1 FROM download_removals WHERE attempt=?", [attempt]).isEmpty
    }

    func prepareDownloadRemoval(episodeID: Int) throws -> DownloadRemoval? {
        var intent: DownloadRemoval?
        try transaction {
            guard let record = try download(episodeID: episodeID) else { return }
            guard record.state != "DOWNLOADING" else { throw DownloadError.inUse }
            guard record.state != "STREAM_ONLY" else { return }
            guard UUID(uuidString: record.attempt)?.uuidString == record.attempt else { throw LibraryDatabaseError.invalidInput }
            try execute("INSERT OR IGNORE INTO download_removals(episode_id,attempt,created_at) VALUES(?,?,?)",
                        [String(episodeID),record.attempt,String(Date().timeIntervalSince1970)])
            intent = DownloadRemoval(episodeID: episodeID, attempt: record.attempt)
        }
        return intent
    }

    func finishDownloadRemoval(_ intent: DownloadRemoval) throws {
        try transaction {
            // A newer download for this episode must never be changed by recovery of an old intent.
            try execute("""
                UPDATE downloads SET state='STREAM_ONLY',received_bytes=0,expected_bytes=NULL,error_code=NULL
                WHERE episode_id=? AND attempt=?
                """, [String(intent.episodeID),intent.attempt])
            try execute("DELETE FROM download_removals WHERE episode_id=? AND attempt=?", [String(intent.episodeID),intent.attempt])
        }
    }
}
