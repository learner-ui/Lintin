import CryptoKit
import Foundation

/// Desktop `discovery/recommendations.py`: deterministic, local-only daily recommendations.
enum DiscoveryRecommendations {
    static func utcDay(_ date: Date = Date()) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    /// Whole days between the recommendation day and the episode's own (UTC) publication date.
    static func ageDays(day: String, published: String) -> Int {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var parsed = iso.date(from: published)
        if parsed == nil { iso.formatOptions = [.withInternetDateTime]; parsed = iso.date(from: published) }
        let dayFormat = ISO8601DateFormatter()
        dayFormat.formatOptions = [.withFullDate]
        guard let parsed, let today = dayFormat.date(from: day) else { return 3650 }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: parsed), to: today).day ?? 3650
        return max(0, days)
    }

    static func tie(day: String, id: Int) -> String {
        SHA256.hash(data: Data("\(day):\(id)".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func recommend(_ episodes: [DiscoveryEpisode], affinity: [String: Double], podcastWeights: [Int: Double] = [:],
                          excluded: Set<Int> = [], limit: Int = 18, day: String) -> [DiscoveryEpisode] {
        guard limit > 0 else { return [] }
        // Python `{e.id: e}.values()`: first-seen order, last value.
        var order: [Int] = []
        var latest: [Int: DiscoveryEpisode] = [:]
        for episode in episodes where !excluded.contains(episode.id) {
            if latest[episode.id] == nil { order.append(episode.id) }
            latest[episode.id] = episode
        }
        let candidates = order.map { latest[$0]! }
        func interest(_ episode: DiscoveryEpisode) -> Double {
            min(podcastWeights[episode.podcast_id] ?? 0, 12) + min(affinity[(episode.category ?? "").lowercased()] ?? 0, 12)
        }
        var ties: [Int: String] = [:]
        for episode in candidates { ties[episode.id] = tie(day: day, id: episode.id) }
        func score(_ episode: DiscoveryEpisode) -> Double {
            let age = Double(ageDays(day: day, published: episode.published_at))
            let rank = Double(episode.podcast_rank.flatMap { $0 == 0 ? nil : $0 } ?? 100)
            return interest(episode) + 3 / (1 + age / 30) + 2 / (1 + rank / 10)
        }
        let scores = Dictionary(uniqueKeysWithValues: candidates.map { ($0.id, score($0)) })
        let ranked = candidates.sorted { scores[$0.id]! != scores[$1.id]! ? scores[$0.id]! > scores[$1.id]! : ties[$0.id]! < ties[$1.id]! }
        // Every fourth slot explores outside known interests when such content exists.
        let exploration = candidates.filter { interest($0) == 0 }.sorted { ties[$0.id]! < ties[$1.id]! }
        var selected: [DiscoveryEpisode] = []
        var seen = Set<Int>()
        var counts: [Int: Int] = [:]
        for position in 0..<limit {
            let pool = position % 4 == 3 && !exploration.isEmpty ? exploration : ranked
            let eligible = { (episode: DiscoveryEpisode) in !seen.contains(episode.id) && (counts[episode.podcast_id] ?? 0) < 2 }
            guard let choice = pool.first(where: eligible) ?? ranked.first(where: eligible) else { break }
            selected.append(choice)
            seen.insert(choice.id)
            counts[choice.podcast_id, default: 0] += 1
        }
        return selected
    }
}
