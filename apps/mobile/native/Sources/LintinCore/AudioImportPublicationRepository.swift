import Foundation

struct AudioImportPublication {
    let attempt: String
    let title: String
    let bytes: Int64
    let metadata: AudioImportMetadata?
}

extension LibraryDatabase {
    func migrateAudioImportPublications() throws {
        try execute("""
            CREATE TABLE audio_import_publications(
                attempt TEXT PRIMARY KEY, title TEXT NOT NULL, byte_count INTEGER NOT NULL CHECK(byte_count > 0),
                description TEXT, keywords TEXT, speakers TEXT
            )
            """)
        try execute("PRAGMA user_version=17")
    }

    func audioImportPublications() throws -> [AudioImportPublication] {
        try query("SELECT attempt,title,byte_count,description,keywords,speakers FROM audio_import_publications ORDER BY attempt").map { row in
            guard let attempt = row[0], UUID(uuidString: attempt)?.uuidString == attempt,
                  let title = row[1], let bytes = row[2].flatMap(Int64.init), bytes > 0 else {
                throw LibraryDatabaseError.invalidInput
            }
            let metadata: AudioImportMetadata?
            if let description = row[3], let keywords = row[4], let speakers = row[5] {
                metadata = try AudioImportMetadata(title: title, description: description, keywords: keywords, speakers: speakers)
            } else {
                guard row[3] == nil, row[4] == nil, row[5] == nil else { throw LibraryDatabaseError.invalidInput }
                metadata = nil
            }
            return AudioImportPublication(attempt: attempt, title: title, bytes: bytes, metadata: metadata)
        }
    }

    func prepareAudioImportPublication(_ publication: AudioImportPublication) throws {
        guard UUID(uuidString: publication.attempt)?.uuidString == publication.attempt, publication.bytes > 0,
              !publication.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              publication.title.count <= 1000, !publication.title.contains("\0") else {
            throw LibraryDatabaseError.invalidInput
        }
        try execute("INSERT INTO audio_import_publications(attempt,title,byte_count,description,keywords,speakers) VALUES(?,?,?,?,?,?)",
                    [publication.attempt, publication.title, String(publication.bytes), publication.metadata?.description,
                     publication.metadata?.keywords, publication.metadata?.speakers])
    }

    func clearAudioImportPublication(attempt: String) throws {
        try execute("DELETE FROM audio_import_publications WHERE attempt=?", [attempt])
    }
}
