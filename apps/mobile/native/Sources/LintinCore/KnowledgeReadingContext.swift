import Foundation

/// Production reading_draft_with_sources. Context is prompt input, not a support validator.
enum KnowledgeReadingContext {
    static func build(draft: [String: Any], plan: KnowledgeSpinePlan,
                      segments: [[String: Any]]) throws -> [String: Any] {
        guard segments.count == plan.segmentCount else {
            throw KnowledgeSpineError.invalid("Spine source count changed after validation")
        }

        func context(_ indices: [Any]) throws -> [[String: Any]] {
            let valid = Set(indices.compactMap {
                try? KnowledgeSpinePlan.sourceIndex($0, field: "source", count: segments.count)
            })
            let nearby = Set(valid.flatMap { index in
                [index - 1, index, index + 1].filter { segments.indices.contains($0) }
            })
            return try nearby.sorted().map { index in
                guard let text = segments[index]["text"] else {
                    throw KnowledgeSpineError.invalid("Reading source context requires original source text")
                }
                return ["source_index": index, "text": text, "selected": valid.contains(index)]
            }
        }

        func annotate(_ value: Any) throws -> Any {
            if let list = value as? [Any] { return try list.map(annotate) }
            guard let mapping = value as? [String: Any] else { return value }
            var result = try mapping.mapValues(annotate)
            if let indices = mapping["source_indices"] as? [Any] {
                result["source_context"] = try context(indices)
            }
            return result
        }

        var result = try draft.mapValues(annotate)
        if let indices = draft["source_indices"] as? [Any] {
            result["source_context"] = try context(indices)
        }
        let summary = draft["summary_source_indices"]
        if let indices = summary as? [Any] {
            result["summary_source_context"] = try context(indices)
        } else if summary == nil || summary is NSNull || summary is String || summary is [String: Any]
                    || (summary as? NSNumber)?.doubleValue == 0 {
            // Python iterates string/dict keys (none are ints); false/null/missing use [].
            result["summary_source_context"] = [[String: Any]]()
        } else {
            throw KnowledgeSpineError.invalid("Reading summary source indices must be iterable")
        }
        result["chapter_previews_to_check"] = try plan.chapters.enumerated().map { index, chapter in
            guard let preview = chapter.preview else {
                throw KnowledgeSpineError.invalid("Reading source context requires chapter previews")
            }
            return ["chapter_index": index, "preview": preview,
                    "source_context": try context(Array(chapter.start...chapter.end))] as [String: Any]
        }
        return result
    }
}
