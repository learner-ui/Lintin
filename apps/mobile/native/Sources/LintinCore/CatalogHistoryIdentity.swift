import Foundation

enum CatalogHistoryIdentity {
    static func title(_ text: String) -> String {
        text.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(String.init).joined()
    }
    static func date(_ value: String?) -> Double? {
        guard let value, let normalized = FeedPublicationDate.normalize(value) else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: normalized)?.timeIntervalSince1970
    }
    static func verifies(title expected: String, known: [FeedEpisode], source: ParsedFeed) -> Bool {
        guard title(expected) == title(source.title) else { return false }
        var anchors = Set<String>()
        let candidates = Dictionary(grouping: source.episodes, by: { title($0.title) })
        for local in known {
            guard let localDate = date(local.publishedAt), let duration = local.duration else { continue }
            let matches = (candidates[title(local.title)] ?? []).filter { item in
                guard let itemDate = date(item.publishedAt), let itemDuration = item.duration else { return false }
                return abs(localDate - itemDate) <= 300 && abs(duration - itemDuration) <= 3
            }
            if matches.count == 1 { anchors.insert(matches[0].guid) }
        }
        return anchors.count >= 3
    }
    static func older(_ items: [FeedEpisode], known: [FeedEpisode]) -> [FeedEpisode] {
        var keys = Set(known.map(\.guid)), media = Set(known.compactMap(\.audioURL))
        func identity(_ item: FeedEpisode) -> String { title(item.title) + "|" + (item.publishedAt.flatMap(FeedPublicationDate.normalize) ?? item.guid) }
        var titles = Set(known.map(identity))
        let cutoff = known.compactMap { date($0.publishedAt) }.min()
        let ordered = items.map { ($0, date($0.publishedAt)) }.sorted { ($0.1 ?? 0, $0.0.guid) > ($1.1 ?? 0, $1.0.guid) }
        return ordered.filter { item, time in
            guard !keys.contains(item.guid), !titles.contains(identity(item)), item.audioURL.map({ !media.contains($0) }) ?? true else { return false }
            if let cutoff { guard let time, time <= cutoff else { return false } }
            keys.insert(item.guid); titles.insert(identity(item)); if let url = item.audioURL { media.insert(url) }
            return true
        }.map(\.0)
    }
}
