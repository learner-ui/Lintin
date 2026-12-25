import Foundation

/// Normalize only dates actually supplied by a feed. Missing/invalid dates stay absent.
enum FeedPublicationDate {
    static func normalize(_ value: String) -> String? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = iso.date(from: text)
        if date == nil {
            iso.formatOptions = [.withInternetDateTime]
            date = iso.date(from: text)
        }
        if date == nil {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.isLenient = false
            for format in ["EEE, d MMM yyyy HH:mm:ss Z", "d MMM yyyy HH:mm:ss Z",
                           "EEE, d MMM yyyy HH:mm Z", "d MMM yyyy HH:mm Z"] {
                formatter.dateFormat = format
                if let parsed = formatter.date(from: text) { date = parsed; break }
            }
        }
        guard let date else { return nil }
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.string(from: date)
    }
}

// Normalize valid legacy feed dates inside the existing writer transaction.
// Unknown dates remain intact; never manufacture dates from the current clock.
extension LibraryDatabase {
    func migratePublicationDates() throws {
        for row in try query("SELECT id,published_at FROM episodes WHERE published_at IS NOT NULL") {
            guard let id = row[0], let original = row[1],
                  let normalized = FeedPublicationDate.normalize(original), normalized != original else { continue }
            try execute("UPDATE episodes SET published_at=? WHERE id=?", [normalized, id])
        }
        try execute("PRAGMA user_version=35")
    }
}
