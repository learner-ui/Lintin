import Foundation

struct DownloadPublication {
    let episodeID: Int
    let attempt: String
    let bytes: Int64
}

extension LibraryDatabase {
    func migrateDownloadPublications() throws {
        try execute("""
            CREATE TABLE download_publications(
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                attempt TEXT NOT NULL PRIMARY KEY,
                byte_count INTEGER NOT NULL CHECK(byte_count>0)
            )
            """)
        try execute("PRAGMA user_version=16")
    }

    func downloadPublications() throws -> [DownloadPublication] {
        try query("SELECT episode_id,attempt,byte_count FROM download_publications ORDER BY episode_id").map { row in
            guard let id = row[0].flatMap(Int.init), id > 0, let attempt = row[1],
                  UUID(uuidString: attempt)?.uuidString == attempt,
                  let bytes = row[2].flatMap(Int64.init), bytes > 0 else { throw LibraryDatabaseError.invalidInput }
            return DownloadPublication(episodeID: id, attempt: attempt, bytes: bytes)
        }
    }

    func prepareDownloadPublication(episodeID: Int, attempt: String, bytes: Int64) throws {
        try transaction {
            guard let record = try download(episodeID: episodeID), record.attempt == attempt,
                  record.state == "DOWNLOADING", bytes > 0 else { throw DownloadError.staleAttempt }
            try execute("INSERT INTO download_publications(episode_id,attempt,byte_count) VALUES(?,?,?)",
                        [String(episodeID),attempt,String(bytes)])
        }
    }

    func finishDownloadPublication(_ publication: DownloadPublication) throws {
        try transaction {
            try transitionDownload(attempt: publication.attempt, state: "DOWNLOADED", bytes: publication.bytes)
            try clearDownloadPublication(attempt: publication.attempt)
        }
    }

    func clearDownloadPublication(attempt: String) throws {
        try execute("DELETE FROM download_publications WHERE attempt=?", [attempt])
    }
}
