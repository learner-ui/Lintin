import CoreFoundation
import Foundation

enum KnowledgeSpineError: Error, Equatable {
    case invalid(String)
}

/// Production knowledge_spine.validate_spine_plan; no candidate outline planner or provider calls.
/// A private initializer ensures outline construction consumes a validated, locked plan.
struct KnowledgeSpinePlan {
    struct Topic {
        let title: String
        let focus: String
        let summarySentence: String?
        let start: Int
        let end: Int

        var json: [String: Any] {
            var value: [String: Any] = ["title": title, "focus": focus,
                                       "start_source_index": start, "end_source_index": end]
            if let summarySentence { value["summary_sentence"] = summarySentence }
            return value
        }
    }

    struct Chapter {
        let title: String
        let start: Int
        let end: Int
        let group: String?
        let preview: String?
        let topics: [Topic]

        var json: [String: Any] {
            var value: [String: Any] = ["title": title, "start_source_index": start,
                                       "end_source_index": end, "topics": topics.map(\.json)]
            if let group { value["group"] = group }
            if let preview { value["preview"] = preview }
            return value
        }
    }

    let chapters: [Chapter]
    let editorialProfile: [String: String]?
    let segmentCount: Int

    private init(chapters: [Chapter], editorialProfile: [String: String]?, segmentCount: Int) {
        self.chapters = chapters
        self.editorialProfile = editorialProfile
        self.segmentCount = segmentCount
    }

    var json: [String: Any] {
        var value: [String: Any] = ["chapters": chapters.map(\.json)]
        if let editorialProfile { value["editorial_profile"] = editorialProfile }
        return value
    }

    /// Production plan-stage entry: cached and new candidates share the same requirements.
    static func validate(_ value: Any, segmentCount: Int, planDefinition: ProductionPrompt) throws -> KnowledgeSpinePlan {
        let plan = try validate(value, segmentCount: segmentCount)
        try plan.validateRequirements(constraints: planDefinition.constraints)
        return plan
    }

    static func validate(_ value: Any, segmentCount: Int) throws -> KnowledgeSpinePlan {
        guard let plan = value as? [String: Any], let rawChapters = plan["chapters"] as? [Any] else {
            throw KnowledgeSpineError.invalid("Spine plan must contain a chapters array")
        }
        guard (1...24).contains(rawChapters.count) else {
            throw KnowledgeSpineError.invalid("Spine plan must contain 1-24 chapters")
        }
        guard segmentCount > 0 else {
            throw KnowledgeSpineError.invalid("Spine plan requires transcript segments")
        }
        var chapters: [Chapter] = []
        var previousStart = -1
        for (index, raw) in rawChapters.enumerated() {
            let field = "chapter \(index)"
            let chapter = try mapping(raw, field: field)
            let title = try text(chapter["title"], field: "\(field) title", maximum: 96)
            let start = try sourceIndex(chapter["start_source_index"], field: "\(field) start_source_index", count: segmentCount)
            let end = try sourceIndex(chapter["end_source_index"], field: "\(field) end_source_index", count: segmentCount)
            guard start <= end else { throw KnowledgeSpineError.invalid("\(field) source range is reversed") }
            guard start >= previousStart else { throw KnowledgeSpineError.invalid("Spine chapters must follow transcript order") }
            previousStart = start
            let group = try isNull(chapter["group"]) ? nil : text(chapter["group"], field: "\(field) group", maximum: 96)
            guard let rawTopics = chapter["topics"] as? [Any], (1...24).contains(rawTopics.count) else {
                throw KnowledgeSpineError.invalid("\(field) must contain 1-24 topics")
            }
            var previousTopicStart = start
            var topics: [Topic] = []
            for (topicIndex, rawTopic) in rawTopics.enumerated() {
                let topicField = "\(field) topic \(topicIndex)"
                let topic = try mapping(rawTopic, field: topicField)
                let topicTitle = try text(topic["title"], field: "\(topicField) title", maximum: 96)
                let focus = try text(topic["focus"], field: "\(topicField) focus", maximum: 800)
                let sentence = try chapter["preview"] == nil || topic["summary_sentence"] != nil
                    ? text(topic["summary_sentence"], field: "topic summary_sentence", maximum: 1200) : nil
                let topicStart = try sourceIndex(topic["start_source_index"], field: "\(topicField) start_source_index", count: segmentCount)
                let topicEnd = try sourceIndex(topic["end_source_index"], field: "\(topicField) end_source_index", count: segmentCount)
                guard topicStart <= topicEnd else { throw KnowledgeSpineError.invalid("\(topicField) source range is reversed") }
                guard topicStart >= start, topicEnd <= end else { throw KnowledgeSpineError.invalid("\(topicField) lies outside its chapter") }
                guard topicStart >= previousTopicStart else { throw KnowledgeSpineError.invalid("\(field) topics must follow transcript order") }
                previousTopicStart = topicStart
                topics.append(Topic(title: topicTitle, focus: focus, summarySentence: sentence, start: topicStart, end: topicEnd))
            }
            let preview = try chapter["preview"] == nil ? nil : text(chapter["preview"], field: "chapter preview", maximum: 2400)
            chapters.append(Chapter(title: title, start: start, end: end, group: group, preview: preview, topics: topics))
        }
        let groups = chapters.map(\.group)
        guard groups.allSatisfy({ $0 == nil }) || groups.allSatisfy({ $0 != nil }) else {
            throw KnowledgeSpineError.invalid("Spine plan cannot mix grouped and ungrouped chapters")
        }
        // Use byte identity rather than Swift canonical equivalence for group adjacency.
        let groupKeys = groups.map { $0.map { Array($0.utf8) } }
        for index in 1..<groupKeys.count {
            if groupKeys[index] != groupKeys[index - 1], groupKeys[..<index].contains(groupKeys[index]) {
                throw KnowledgeSpineError.invalid("Spine groups must contain adjacent chapters")
            }
        }
        var profile: [String: String]?
        if let rawProfile = plan["editorial_profile"] {
            let input = try mapping(rawProfile, field: "editorial_profile")
            guard let format = input["format"] as? String,
                  ["news_digest", "thematic_analysis", "interview", "narrative", "mixed"].contains(format) else {
                throw KnowledgeSpineError.invalid("Invalid editorial format")
            }
            profile = ["format": format,
                       "reason": try text(input["reason"], field: "editorial profile reason", maximum: 800)]
        }
        return KnowledgeSpinePlan(chapters: chapters, editorialProfile: profile, segmentCount: segmentCount)
    }

    /// The production service imposes these gates from the selected version's constraints.
    func validateRequirements(constraints: [String]) throws {
        if constraints.contains("transcript_editorial_profile"), editorialProfile == nil {
            throw KnowledgeSpineError.invalid("Reading plan requires transcript editorial profile")
        }
        if constraints.contains("chapter_preview_not_sentence_count"), chapters.contains(where: { $0.preview == nil }) {
            throw KnowledgeSpineError.invalid("Editorial spine v2 requires chapter-level preview")
        }
    }

    /// Timestamps come from the supplied transcript, never from model-authored timestamps.
    func outline(segments: [[String: Any]]) throws -> [[String: Any]] {
        guard segments.count == segmentCount else {
            throw KnowledgeSpineError.invalid("Spine source count changed after validation")
        }
        return try chapters.map { chapter in
            let preview: String
            if let authored = chapter.preview {
                preview = authored
            } else {
                preview = try chapter.topics.map { topic in
                    guard let sentence = topic.summarySentence else {
                        throw KnowledgeSpineError.invalid("topic summary_sentence must be nonempty text")
                    }
                    return sentence.unicodeScalars.last.map { "。！？.!?".unicodeScalars.contains($0) } == true
                        ? sentence : sentence + "。"
                }.joined()
            }
            var item: [String: Any] = ["title": chapter.title,
                                      "start_seconds": Self.timestamp(segments[chapter.start]["start_seconds"]),
                                      "preview": preview]
            if let group = chapter.group { item["group"] = group }
            return item
        }
    }

    static func mapping(_ value: Any?, field: String) throws -> [String: Any] {
        guard let value = value as? [String: Any] else {
            throw KnowledgeSpineError.invalid("\(field) must be an object")
        }
        return value
    }

    static func text(_ value: Any?, field: String, maximum: Int) throws -> String {
        guard let value = value as? String, !KnowledgeTextContract.trim(value).isEmpty else {
            throw KnowledgeSpineError.invalid("\(field) must be nonempty text")
        }
        let result = KnowledgeTextContract.trim(value)
        guard result.unicodeScalars.count <= maximum else { throw KnowledgeSpineError.invalid("\(field) is too long") }
        return result
    }

    static func sourceIndex(_ value: Any?, field: String, count: Int) throws -> Int {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              !["f", "d"].contains(String(cString: number.objCType)),
              number.compare(NSNumber(value: 0)) != .orderedAscending,
              number.compare(NSNumber(value: count)) == .orderedAscending else {
            throw KnowledgeSpineError.invalid("\(field) must be an in-range integer")
        }
        return number.intValue
    }

    static func timestamp(_ value: Any?) -> Any {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue >= 0 else { return NSNull() }
        return number
    }

    static func isNull(_ value: Any?) -> Bool { value == nil || value is NSNull }
}
