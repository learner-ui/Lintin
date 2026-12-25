import Foundation

public enum DownloadError: Error { case alreadyExists, staleAttempt, invalidFile, invalidResponse, inUse }

/// This is the bridge projection: no filesystem path, source credential or resume blob.
public struct DownloadRecord: Codable, Equatable, Sendable {
    public let episodeID: Int
    public let attempt: String
    public let state: String
    public let receivedBytes: Int64
    public let expectedBytes: Int64?
    public let errorCode: String?
}

public struct DownloadRequest: Sendable {
    public let episodeID: Int
    public let attempt: String
    public let url: URL
    public let resumeData: Data?
}

public struct DownloadSnapshot: Codable, Sendable {
    public let revision: Int
    public let downloads: [DownloadRecord]
    public let downloadedBytes: Int64
}

extension LibraryDatabase {
    func downloadSnapshot() throws -> DownloadSnapshot {
        var snapshot: DownloadSnapshot?
        try transaction {
            let records = try downloads()
            guard let revision = try query("SELECT revision FROM download_revision WHERE id=1").first?[0].flatMap(Int.init) else {
                throw LibraryDatabaseError.invalidInput
            }
            snapshot = DownloadSnapshot(revision: revision, downloads: records,
                downloadedBytes: records.filter { $0.state == "DOWNLOADED" }.reduce(0) { $0 + $1.receivedBytes })
        }
        return snapshot!
    }
    public func downloads() throws -> [DownloadRecord] {
        try downloadRows(query("SELECT episode_id,attempt,state,received_bytes,expected_bytes,error_code FROM downloads ORDER BY episode_id"))
    }

    func download(episodeID: Int) throws -> DownloadRecord? {
        try downloadRows(query("SELECT episode_id,attempt,state,received_bytes,expected_bytes,error_code FROM downloads WHERE episode_id=?", [String(episodeID)])).first
    }

    private func downloadRows(_ rows: [[String?]]) throws -> [DownloadRecord] {
        try rows.map { row in
            guard let id = row[0].flatMap(Int.init), let attempt = row[1], UUID(uuidString: attempt) != nil,
                  let state = row[2], let bytes = row[3].flatMap(Int64.init) else { throw LibraryDatabaseError.invalidInput }
            return DownloadRecord(episodeID: id, attempt: attempt, state: state, receivedBytes: bytes,
                                  expectedBytes: row[4].flatMap(Int64.init), errorCode: row[5])
        }
    }

    public func reserveDownload(episodeID: Int) throws -> DownloadRequest {
        let source = try playbackSource(episodeID: episodeID, preferLocal: false)
        let attempt = UUID().uuidString
        try transaction {
            if let existing = try downloads().first(where: { $0.episodeID == episodeID }),
               ["DOWNLOADING", "DOWNLOADED"].contains(existing.state) { throw DownloadError.alreadyExists }
            try execute("""
                INSERT INTO downloads(episode_id,attempt,source_url,state,updated_at) VALUES(?,?,?,'DOWNLOADING',?)
                ON CONFLICT(episode_id) DO UPDATE SET attempt=excluded.attempt,source_url=excluded.source_url,
                    state='DOWNLOADING',received_bytes=0,expected_bytes=NULL,updated_at=excluded.updated_at,error_code=NULL
                """, [String(episodeID), attempt, source.url.absoluteString, String(Date().timeIntervalSince1970)])
        }
        return DownloadRequest(episodeID: episodeID, attempt: attempt, url: source.url, resumeData: nil)
    }

    public func updateDownloadProgress(attempt: String, received: Int64, expected: Int64?) throws {
        guard received >= 0, expected == nil || expected! > 0 else { throw LibraryDatabaseError.invalidInput }
        try execute("""
            UPDATE downloads SET received_bytes=?,expected_bytes=?,updated_at=?
            WHERE attempt=? AND state='DOWNLOADING' AND received_bytes<=?
            """, [String(received), expected.map(String.init), String(Date().timeIntervalSince1970), attempt, String(received)])
    }

    func transitionDownload(attempt: String, state: String, bytes: Int64? = nil, error: String? = nil) throws {
        guard ["DOWNLOADED", "FAILED", "STREAM_ONLY"].contains(state), bytes == nil || bytes! > 0 else {
            throw LibraryDatabaseError.invalidInput
        }
        guard let record = try downloads().first(where: { $0.attempt == attempt }), record.state == "DOWNLOADING" else {
            throw DownloadError.staleAttempt
        }
        try execute("""
            UPDATE downloads SET state=?,received_bytes=COALESCE(?,received_bytes),error_code=?,updated_at=?
            WHERE attempt=? AND state='DOWNLOADING'
            """, [state, bytes.map(String.init), error, String(Date().timeIntervalSince1970), attempt])
    }

    func markDownloadMissing(attempt: String) throws {
        try execute("UPDATE downloads SET state='FAILED',error_code='FILE_MISSING' WHERE attempt=? AND state='DOWNLOADED'", [attempt])
    }
}
