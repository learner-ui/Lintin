import Foundation
import GRDB

/// One application-owned writer, injected into every service. No SQL or handles cross the bridge.
/// https://github.com/groue/GRDB.swift/blob/v7.11.1/README.md#database-connections
public final class NativeDatabaseWriter: Sendable {
    let url: URL
    let queue: DatabaseQueue

    public init(url: URL) throws {
        guard url.isFileURL else { throw LibraryDatabaseError.invalidInput }
        self.url = url.standardizedFileURL.resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: self.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        var configuration = Configuration()
        configuration.foreignKeysEnabled = true
        configuration.busyMode = .timeout(5)
        do {
            queue = try DatabaseQueue(path: self.url.path, configuration: configuration)
            try queue.writeWithoutTransaction { db in try db.execute(sql: "PRAGMA journal_mode=WAL") }
        } catch let error as DatabaseError {
            throw LibraryDatabaseError.sqlite(error.resultCode.rawValue)
        }
    }
}
