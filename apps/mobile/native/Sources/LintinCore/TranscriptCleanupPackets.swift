import Foundation

/// Keep the legacy logical batch/cache identity, but bound new network work before
/// submission. Whole source rows, including IDs/times, are never truncated.
enum TranscriptCleanupPackets {
    static func split(_ rows: [[String: Any]], maximumRows: Int = 64,
                      maximumCharacters: Int = 12_000) throws -> [[[String: Any]]] {
        var result: [[[String: Any]]] = [], current: [[String: Any]] = [], size = 0
        for row in rows {
            let count = try TranscriptCleanupGeneration.json(row).unicodeScalars.count
            if !current.isEmpty && (current.count >= maximumRows || size + count > maximumCharacters) {
                result.append(current); current = []; size = 0
            }
            current.append(row); size += count
        }
        if !current.isEmpty { result.append(current) }
        return result
    }
}
