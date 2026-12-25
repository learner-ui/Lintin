import Foundation

/// A picker receipt, not a filesystem capability. Only the importer resolves its random token.
public struct AudioImportDraft: Sendable {
    public let token: String
    public let name: String
    public let bytes: Int64
}

public struct AudioImportMetadata: Sendable {
    public let title: String
    public let description: String
    public let keywords: String
    public let speakers: String

    public init(title: String, description: String = "", keywords: String = "", speakers: String = "") throws {
        let values = [title, description, keywords, speakers].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !values[0].isEmpty,
              zip(values, [200, 5000, 1000, 1000]).allSatisfy({ !$0.0.contains("\0") && $0.0.utf16.count <= $0.1 }) else {
            throw LibraryDatabaseError.invalidInput
        }
        self.title = values[0]; self.description = values[1]; self.keywords = values[2]; self.speakers = values[3]
    }
}
