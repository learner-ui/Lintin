import Foundation

public enum ClipError: Error, Equatable {
    case invalidRange, audioUnavailable, outsideAudio, undecodableSource, exportFailed
    case requestConflict, notFound, fileMissing
}

/// Desktop Clip card fields (`ClipReadStore`) plus the managed file facts the device verified.
public struct ClipItem: Codable, Equatable, Sendable {
    public let id: String
    public let episode_id: Int
    public let start_seconds: Double
    public let end_seconds: Double
    public let title: String
    public let status: String
    public let created_at: String
    public let episode_title: String
    public let podcast_title: String
    public let podcast_id: Int
    public let episode_image_url: String?
    public let podcast_image_url: String?
    public let list_id: Int?
    public let added_at: String?
    public let list_name: String?
    public let excerpt: String
    public let duration_seconds: Double
    public let byte_count: Int
}

/// One immutable, time-ordered transcript unit inside a Clip range (desktop detail `sentences`).
public struct ClipSentence: Codable, Equatable, Sendable {
    public let id: Int
    public let start_seconds: Double
    public let end_seconds: Double
    public let speaker: String?
    public let text: String
}

struct ClipPublication {
    let id: String
    let episodeID: Int
    let start: Double
    let end: Double
    let title: String
    let fileName: String
    let byteCount: Int
    let duration: Double
    let requestID: String?
    let createdAt: String
}

extension LibraryDatabase {
    /// Clips are real audio files. A publish/remove intent is recorded before any managed file work
    /// so launch reconciliation can finish or roll back what a crash interrupted.
    func migrateClips() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS clips(
                id TEXT PRIMARY KEY CHECK(length(id)=32),
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                start_seconds REAL NOT NULL CHECK(start_seconds>=0),
                end_seconds REAL NOT NULL CHECK(end_seconds>start_seconds AND end_seconds-start_seconds<=600),
                title TEXT NOT NULL,
                file_name TEXT NOT NULL UNIQUE,
                byte_count INTEGER NOT NULL CHECK(byte_count>0),
                duration_seconds REAL NOT NULL CHECK(duration_seconds>0),
                request_id TEXT UNIQUE,
                created_at TEXT NOT NULL
            )
            """)
        try execute("CREATE INDEX IF NOT EXISTS clips_episode_created ON clips(episode_id,created_at)")
        try execute("""
            CREATE TABLE IF NOT EXISTS clip_list_memberships(
                clip_id TEXT PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
                list_id INTEGER NOT NULL REFERENCES episode_lists(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS clip_file_operations(
                clip_id TEXT PRIMARY KEY CHECK(length(clip_id)=32),
                kind TEXT NOT NULL CHECK(kind IN ('publish','remove')),
                created_at REAL NOT NULL
            )
            """)
        // Desktop clip_summaries: one derived summary per Clip, bound to its evidence fingerprint.
        try execute("""
            CREATE TABLE IF NOT EXISTS clip_summaries(
                clip_id TEXT PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
                request_id TEXT NOT NULL UNIQUE,
                input_sha256 TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('RUNNING','SUCCEEDED','FAILED')),
                summary_json TEXT, run_id TEXT, error TEXT, capability_id TEXT,
                updated_at REAL NOT NULL,
                CHECK((status='SUCCEEDED')=(summary_json IS NOT NULL))
            )
            """)
        // Audited boundary requests: identical complete inputs may reuse a validated success;
        // an in-flight row left by a terminated process becomes RESULT_UNKNOWN, never a retry.
        try execute("""
            CREATE TABLE IF NOT EXISTS clip_boundary_runs(
                id TEXT PRIMARY KEY,
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                request_fingerprint TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('IN_FLIGHT','SUCCEEDED','FAILED','RESULT_UNKNOWN')),
                output_json TEXT, capability_id TEXT NOT NULL, created_at REAL NOT NULL, finished_at REAL
            )
            """)
        try execute("CREATE INDEX IF NOT EXISTS clip_boundary_reuse ON clip_boundary_runs(request_fingerprint,status)")
        try execute("PRAGMA user_version=31")
    }

    static func clipTimestamp(_ date: Date = Date()) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    func clip(requestID: String) throws -> ClipItem? {
        guard let id = try query("SELECT id FROM clips WHERE request_id=?", [requestID]).first?[0] else { return nil }
        return try clips(clipID: id).first
    }

    func recordClipOperation(clipID: String, kind: String) throws {
        try execute("INSERT INTO clip_file_operations(clip_id,kind,created_at) VALUES(?,?,?)",
                    [clipID, kind, String(Date().timeIntervalSince1970)])
    }

    func finishClipOperation(clipID: String) throws {
        try execute("DELETE FROM clip_file_operations WHERE clip_id=?", [clipID])
    }

    func pendingClipOperations() throws -> [(id: String, kind: String)] {
        try query("SELECT clip_id,kind FROM clip_file_operations ORDER BY created_at").map { row in
            guard let id = row[0], let kind = row[1] else { throw LibraryDatabaseError.invalidInput }
            return (id, kind)
        }
    }

    /// The row and the end of the publish intent commit together, after the file is verified in place.
    func publishClip(_ clip: ClipPublication) throws {
        try transaction {
            guard try query("SELECT kind FROM clip_file_operations WHERE clip_id=?", [clip.id]).first?[0] == "publish" else {
                throw ClipError.exportFailed
            }
            try execute("""
                INSERT INTO clips(id,episode_id,start_seconds,end_seconds,title,file_name,byte_count,duration_seconds,request_id,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?)
                """, [clip.id, String(clip.episodeID), String(clip.start), String(clip.end), clip.title, clip.fileName,
                      String(clip.byteCount), String(clip.duration), clip.requestID, clip.createdAt])
            try finishClipOperation(clipID: clip.id)
        }
    }

    /// Removes the row (memberships cascade) and leaves a remove intent for the managed file.
    func beginClipRemoval(id: String) throws -> String {
        var fileName = ""
        try transaction {
            guard let name = try query("SELECT file_name FROM clips WHERE id=?", [id]).first?[0] else { throw ClipError.notFound }
            fileName = name
            try execute("DELETE FROM clips WHERE id=?", [id])
            try execute("INSERT INTO clip_file_operations(clip_id,kind,created_at) VALUES(?,?,?) ON CONFLICT(clip_id) DO UPDATE SET kind='remove'",
                        [id, "remove", String(Date().timeIntervalSince1970)])
        }
        return fileName
    }

    func clipFileName(id: String) throws -> String {
        guard let name = try query("SELECT file_name FROM clips WHERE id=?", [id]).first?[0] else { throw ClipError.notFound }
        return name
    }

    /// Newest first, like desktop `ClipReadStore`; excerpts come from the immutable source segments.
    public func clips(limit: Int = -1, listID: Int? = nil, clipID: String? = nil, episodeID: Int? = nil,
                      beforeID: String? = nil, clipIDs: [String]? = nil) throws -> [ClipItem] {
        if let clipIDs, clipIDs.isEmpty { return [] }
        let cursor = try beforeID.map { id -> [String?] in
            guard let row = try query("SELECT created_at,id FROM clips WHERE id=?", [id]).first else { throw ClipError.notFound }
            return row
        }
        let selection = clipIDs.map { " AND c.id IN (" + Array(repeating: "?", count: $0.count).joined(separator: ",") + ")" } ?? ""
        // Built separately: the one-expression form exceeded the Swift 6.3
        // type-checker budget on CI even though newer local toolchains accept it.
        var arguments: [String?] = [
            listID.map(String.init), listID.map(String.init),
            clipID, clipID,
            episodeID.map(String.init), episodeID.map(String.init),
            cursor?[0], cursor?[0], cursor?[0], cursor?[1],
        ]
        arguments.append(contentsOf: (clipIDs ?? []).map { Optional($0) })
        arguments.append(String(limit))
        let rows = try query("""
            SELECT c.id,c.episode_id,c.start_seconds,c.end_seconds,c.title,c.created_at,e.title,p.title,p.id,
                   e.artwork_url,p.artwork_url,m.list_id,m.updated_at,l.name,c.duration_seconds,c.byte_count
            FROM clips c JOIN episodes e ON e.id=c.episode_id JOIN podcasts p ON p.id=e.podcast_id
            LEFT JOIN clip_list_memberships m ON m.clip_id=c.id LEFT JOIN episode_lists l ON l.id=m.list_id
            WHERE (? IS NULL OR m.list_id=?) AND (? IS NULL OR c.id=?) AND (? IS NULL OR c.episode_id=?)
            AND (? IS NULL OR c.created_at < ? OR (c.created_at = ? AND c.id < ?))
            \(selection)
            ORDER BY c.created_at DESC,c.id DESC LIMIT ?
            """, arguments)
        return try rows.map { row in
            guard let id = row[0], let episode = row[1].flatMap(Int.init), let start = row[2].flatMap(Double.init),
                  let end = row[3].flatMap(Double.init), let title = row[4], let created = row[5], let episodeTitle = row[6],
                  let podcastTitle = row[7], let podcast = row[8].flatMap(Int.init), let duration = row[14].flatMap(Double.init),
                  let bytes = row[15].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
            let excerpt = try clipSentences(episodeID: episode, start: start, end: end).map(\.text)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " ")
            return ClipItem(id: id, episode_id: episode, start_seconds: start, end_seconds: end, title: title, status: "SUCCEEDED",
                created_at: created, episode_title: episodeTitle, podcast_title: podcastTitle, podcast_id: podcast,
                episode_image_url: row[9], podcast_image_url: row[10], list_id: row[11].flatMap(Int.init), added_at: row[12],
                list_name: row[13], excerpt: KnowledgeHighlightText.normalize(excerpt), duration_seconds: duration, byte_count: bytes)
        }
    }

    /// Source-transcript units overlapping the range, in time order. Missing transcripts yield none.
    func clipSentences(episodeID: Int, start: Double, end: Double) throws -> [ClipSentence] {
        if let source = try displayTranscript(episodeID: episodeID), source.timingStatus == "word_timestamps" {
            return try episodeTranscriptSegments(source: source).filter { $0.end > start && $0.start < end }.map {
                ClipSentence(id: $0.index, start_seconds: $0.start, end_seconds: $0.end, speaker: $0.speaker, text: $0.text)
            }
        }
        return try query("""
            SELECT source_index,"start","end",speaker,text FROM transcript_segments
            WHERE episode_id=? AND "end">? AND "start"<? ORDER BY "start","end",source_index
            """, [String(episodeID), String(start), String(end)]).map { row in
            guard let index = row[0].flatMap(Int.init), let a = row[1].flatMap(Double.init), let b = row[2].flatMap(Double.init),
                  let text = row[4] else { throw LibraryDatabaseError.invalidInput }
            return ClipSentence(id: index, start_seconds: a, end_seconds: b, speaker: row[3], text: text)
        }
    }

    /// One list per Clip, like desktop: moving to another list replaces the membership.
    public func moveClipToList(clipID: String, listID: Int) throws -> SavedEpisodeList {
        var result: SavedEpisodeList!
        try transaction {
            let list = try savedList(id: listID)
            guard list.kind == nil || list.kind == .clips else { throw SavedListError.kindMismatch }
            guard try !query("SELECT id FROM clips WHERE id=?", [clipID]).isEmpty else { throw ClipError.notFound }
            let now = Self.clipTimestamp()
            try execute("""
                INSERT INTO clip_list_memberships(clip_id,list_id,created_at,updated_at) VALUES(?,?,?,?)
                ON CONFLICT(clip_id) DO UPDATE SET list_id=excluded.list_id,updated_at=excluded.updated_at
                """, [clipID, String(listID), now, now])
            result = try savedList(id: listID)
        }
        return result
    }

    public func removeClipFromList(clipID: String) throws {
        try transaction {
            guard try !query("SELECT id FROM clips WHERE id=?", [clipID]).isEmpty else { throw ClipError.notFound }
            try execute("DELETE FROM clip_list_memberships WHERE clip_id=?", [clipID])
        }
    }
}
