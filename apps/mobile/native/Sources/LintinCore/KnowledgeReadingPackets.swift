import Foundation

/// Production reading_edit_items and batching; character attention bounds are not token budgets.
enum KnowledgeReadingPackets {
    static func items(draft: [String: Any], plan: KnowledgeSpinePlan, sources: [String],
                      quoteCandidates: Bool = false, extendedHighlightContext: Bool = false,
                      sentenceQuoteOptions: Bool = false) throws -> [[String: Any]] {
        guard sources.count == plan.segmentCount else {
            throw KnowledgeSpineError.invalid("Reading source count changed after validation")
        }
        var result: [[String: Any]] = []
        let topics = plan.chapters.flatMap(\.topics)
        func add(_ id: String, kind: String, content: [String: Any], selected: [Any], window: ClosedRange<Int>? = nil) throws {
            var indices = Set<Int>()
            if let window { indices.formUnion(window) }
            else {
                let valid = selected.compactMap { try? KnowledgeSpinePlan.sourceIndex($0, field: id, count: sources.count) }
                let radius = (quoteCandidates || extendedHighlightContext) && kind == "highlights" ? 12 : 2
                for index in valid { indices.formUnion(max(0, index - radius)...min(sources.count - 1, index + radius)) }
                for topic in topics where valid.contains(where: { topic.start <= $0 && $0 <= topic.end }) {
                    indices.formUnion(topic.start...topic.end)
                }
            }
            let ordered = indices.sorted()
            guard let first = ordered.first else {
                throw KnowledgeSpineError.invalid("Reading item \(id) has no original context")
            }
            let rows = ordered.map { ["source_index": $0, "text": KnowledgeHighlightText.normalize(sources[$0])] as [String: Any] }
            let focus: [Any] = selected.isEmpty ? [first as Any] : selected
            var item: [String: Any] = ["id": id, "kind": kind, "source": rows, "draft": content,
                                       "source_indices": focus]
            if quoteCandidates && kind == "highlights" && content["quote"] != nil {
                item["quote_candidates"] = KnowledgeHighlightSuggestions.candidates(
                    sources: ordered.map { .init(index: $0, text: KnowledgeHighlightText.normalize(sources[$0])) },
                    sentencesOnly: sentenceQuoteOptions)
            }
            result.append(item)
        }
        guard let mindmap = draft["mindmap"] as? [String: Any], let chapters = mindmap["children"] as? [[String: Any]],
              chapters.count == plan.chapters.count else {
            throw KnowledgeSpineError.invalid("Reading packets require aligned authored chapters")
        }
        for (ci, chapter) in plan.chapters.enumerated() {
            guard let preview = chapter.preview, let rawTopics = chapters[ci]["children"] as? [[String: Any]],
                  rawTopics.count == chapter.topics.count else {
                throw KnowledgeSpineError.invalid("Reading packets require chapter previews and aligned topics")
            }
            try add("chapter/\(ci)", kind: "outline", content: ["title": chapter.title, "preview": preview], selected: [], window: chapter.start...chapter.end)
            for (ti, topic) in chapter.topics.enumerated() {
                let window = topic.start...topic.end
                try add("topic/\(ci)/\(ti)", kind: "topic_title", content: ["title": topic.title], selected: [], window: window)
                guard let facts = rawTopics[ti]["children"] as? [[String: Any]] else {
                    throw KnowledgeSpineError.invalid("Reading packets require authored fact objects")
                }
                for (fi, fact) in facts.enumerated() {
                    guard let name = fact["name"], let indices = fact["source_indices"] as? [Any] else {
                        throw KnowledgeSpineError.invalid("Reading packets require fact text and source indices")
                    }
                    try add("fact/\(ci)/\(ti)/\(fi)", kind: "mindmap_fact", content: ["name": name], selected: indices, window: window)
                }
            }
        }
        for (field, keys) in [("takeaways", ["text"]), ("qa", ["question", "answer"]),
                              ("keywords", ["term", "description"]), ("highlights", ["reason"])] {
            guard let entries = draft[field] as? [[String: Any]] else {
                throw KnowledgeSpineError.invalid("Reading packets require \(field) objects")
            }
            for (index, entry) in entries.enumerated() {
                guard let selected = entry["source_indices"] as? [Any], keys.allSatisfy({ entry[$0] != nil }) else {
                    throw KnowledgeSpineError.invalid("Reading packets require \(field) content and source indices")
                }
                var content = Dictionary(uniqueKeysWithValues: keys.map { ($0, entry[$0]!) })
                if field == "highlights", let quote = entry["quote"] { content["quote"] = quote }
                try add("\(field)/\(index)", kind: field, content: content, selected: selected)
            }
        }
        return result
    }

    static func batches(_ items: [[String: Any]], separateHighlights: Bool = false) throws -> [[[String: Any]]] {
        if separateHighlights {
            return try batches(items.filter { $0["kind"] as? String != "highlights" })
                + batches(items.filter { $0["kind"] as? String == "highlights" })
        }
        var result: [[[String: Any]]] = [], batch: [[String: Any]] = [], characters = 0
        for item in items {
            guard let rows = item["source"] as? [[String: Any]], rows.allSatisfy({ $0["text"] is String }) else {
                throw KnowledgeSpineError.invalid("Reading batches require text source rows")
            }
            let size = rows.reduce(0) { $0 + ($1["text"] as! String).unicodeScalars.count }
            if !batch.isEmpty && (batch.count >= 5 || characters + size > 24_000) {
                result.append(batch); batch = []; characters = 0
            }
            batch.append(item); characters += size
        }
        if !batch.isEmpty { result.append(batch) }
        return result
    }
}
