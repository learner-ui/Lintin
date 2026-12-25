import Foundation

/// Deterministic production assemble_spine_output only; complete-support evidence follows separately.
/// Never publishes a bundle and never substitutes renderer headings for the locked plan.
enum KnowledgeSpineAssembly {
    private static let fields = KnowledgeOutputShape.fields

    static func assemble(
        _ renderer: Any, plan: Any, episodeTitle: String,
        segments: [[String: Any]], transcript: String
    ) throws -> [String: Any] {
        let locked = try KnowledgeSpinePlan.validate(plan, segmentCount: segments.count)
        guard let output = renderer as? [String: Any] else {
            throw KnowledgeSpineError.invalid("Spine renderer output must be a JSON object")
        }
        for field in fields where field != "outline" && output[field] == nil {
            throw KnowledgeSpineError.invalid("Spine renderer output is missing \(field)")
        }
        guard let summary = output["summary"] as? String else {
            throw KnowledgeSpineError.invalid("Spine renderer summary must be text")
        }
        for field in fields where !["summary", "outline", "mindmap"].contains(field) {
            guard output[field] is [Any] else {
                throw KnowledgeSpineError.invalid("Spine renderer \(field) must be an array")
            }
        }
        let mindmap = try KnowledgeSpinePlan.mapping(output["mindmap"], field: "mindmap")
        guard let rawChapters = mindmap["children"] as? [Any], rawChapters.count == locked.chapters.count else {
            throw KnowledgeSpineError.invalid("Spine renderer changed the chapter count")
        }
        let compactTranscript = Data(KnowledgeTextContract.compact(transcript).utf8)
        var chapters: [[String: Any]] = []
        for (ci, pair) in zip(locked.chapters, rawChapters).enumerated() {
            let (lockedChapter, rawChapter) = pair
            let chapter = try KnowledgeSpinePlan.mapping(rawChapter, field: "rendered chapter \(ci)")
            guard expectedIndex(chapter["chapter_index"], ci) else {
                throw KnowledgeSpineError.invalid("Spine renderer returned an unexpected chapter index")
            }
            guard let rawTopics = chapter["children"] as? [Any], rawTopics.count == lockedChapter.topics.count else {
                throw KnowledgeSpineError.invalid("Spine renderer changed topics in chapter \(ci)")
            }
            var topics: [[String: Any]] = []
            for (ti, pair) in zip(lockedChapter.topics, rawTopics).enumerated() {
                let (lockedTopic, rawTopic) = pair
                let topic = try KnowledgeSpinePlan.mapping(rawTopic, field: "rendered chapter \(ci) topic \(ti)")
                guard expectedIndex(topic["topic_index"], ti) else {
                    throw KnowledgeSpineError.invalid("Spine renderer returned an unexpected topic index")
                }
                guard let rawFacts = topic["children"] as? [Any], !rawFacts.isEmpty else {
                    throw KnowledgeSpineError.invalid("Spine renderer must provide a fact for chapter \(ci) topic \(ti)")
                }
                var facts: [[String: Any]] = []
                for (fi, rawFact) in rawFacts.enumerated() {
                    let fact = try KnowledgeSpinePlan.mapping(rawFact, field: "rendered chapter \(ci) topic \(ti) fact \(fi)")
                    let field = "rendered fact \(ci)/\(ti)/\(fi)"
                    let name = try KnowledgeSpinePlan.text(fact["name"], field: field, maximum: 1200)
                    var normalized: [String: Any] = ["name": name]
                    if !KnowledgeSpinePlan.isNull(fact["source_quote"]) {
                        let quote = try KnowledgeSpinePlan.text(fact["source_quote"], field: "\(field) source_quote", maximum: 1600)
                        let compactQuote = Data(KnowledgeTextContract.compact(quote).utf8)
                        guard compactTranscript.range(of: compactQuote) != nil else {
                            throw KnowledgeSpineError.invalid("\(field) source_quote is not in the transcript")
                        }
                        normalized["source_quote"] = quote
                    }
                    facts.append(normalized)
                }
                topics.append(["name": lockedTopic.title, "children": facts])
            }
            chapters.append(["kind": "chapter", "name": lockedChapter.title,
                             "timestamp": KnowledgeSpinePlan.timestamp(segments[lockedChapter.start]["start_seconds"]),
                             "children": topics])
        }
        var result: [String: Any] = ["summary": KnowledgeTextContract.trim(summary),
                                    "outline": try locked.outline(segments: segments),
                                    "mindmap": ["name": episodeTitle, "children": group(chapters, plan: locked)]]
        for field in fields where !["summary", "outline", "mindmap"].contains(field) {
            result[field] = output[field]
        }
        return result
    }

    private static func expectedIndex(_ value: Any?, _ index: Int) -> Bool {
        // Python assembly uses numeric equality, unlike strict source-index validation.
        // Preserve that distinction; do not silently tighten a production rule here.
        guard let number = value as? NSNumber, number.doubleValue.isFinite else { return false }
        return number.compare(NSNumber(value: index)) == .orderedSame
    }

    private static func group(_ chapters: [[String: Any]], plan: KnowledgeSpinePlan) -> [[String: Any]] {
        guard plan.chapters.contains(where: { $0.group != nil }) else { return chapters }
        var roots: [[String: Any]] = []
        var seen: Set<Data> = []
        for locked in plan.chapters {
            guard let name = locked.group else { continue } // Grouped/ungrouped mixing was rejected.
            guard seen.insert(Data(name.utf8)).inserted else { continue }
            let children = zip(chapters, plan.chapters).compactMap { chapter, item -> [String: Any]? in
                guard let group = item.group, KnowledgeTextContract.equal(name, group) else { return nil }
                return chapter
            }
            roots.append(["kind": "group", "name": name,
                          "timestamp": children[0]["timestamp"] ?? NSNull(), "children": children])
        }
        return roots
    }
}
