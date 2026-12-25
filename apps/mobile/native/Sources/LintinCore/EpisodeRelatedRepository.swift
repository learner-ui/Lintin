import Foundation

extension LibraryDatabase {
    /// Device related rail: saved public catalog + Library metadata, same-podcast first,
    /// then title overlap, newest as tie-break. No network, AI calls or processed-content claim.
    func relatedEpisodes(to target: LibraryEpisode) throws -> [LibraryEpisode] {
        let rows = try query("""
            SELECT e.id,e.title,e.podcast_id FROM episodes e
            LEFT JOIN episode_user_state s ON s.episode_id=e.id
            WHERE e.id<>? AND (e.podcast_id=? OR s.in_library=1 OR
                EXISTS(SELECT 1 FROM discovery_public_episodes d WHERE d.episode_id=e.id))
            ORDER BY (e.podcast_id=?) DESC,e.published_at DESC,e.id DESC LIMIT 600
            """, [String(target.id), String(target.podcastID), String(target.podcastID)])
        let terms = Self.relatedTerms(target.title)
        let ranked = rows.enumerated().compactMap { index, row -> (id: Int, score: Int, index: Int)? in
            guard let id = row[0].flatMap(Int.init), let title = row[1] else { return nil }
            let samePodcast = row[2] == String(target.podcastID)
            let overlap = terms.intersection(Self.relatedTerms(title)).count
            guard samePodcast || overlap >= 2 else { return nil }
            return (id, (samePodcast ? 1000 : 0) + overlap, index)
        }.sorted { $0.score == $1.score ? $0.index < $1.index : $0.score > $1.score }.prefix(8)
        guard !ranked.isEmpty else { return [] }
        let ids = ranked.map { String($0.id) }
        let items = try episodeProjection(clause: "e.id IN (\(ids.map { _ in "?" }.joined(separator: ",")))",
                                         order: "e.id", arguments: ids)
        let byID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        return ranked.compactMap { byID[$0.id] }
    }

    private static func relatedTerms(_ text: String) -> Set<String> {
        let words = text.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { $0.count > 1 }
        var terms = Set(words)
        for word in words where word.unicodeScalars.contains(where: { (0x3400...0x9FFF).contains($0.value) }) {
            let characters = Array(word)
            for index in 0..<(characters.count - 1) { terms.insert(String(characters[index...index+1])) }
        }
        return terms
    }
}
