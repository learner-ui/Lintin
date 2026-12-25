import CoreFoundation
import Foundation

enum KnowledgeChapterError: Error, Equatable {
    case invalid(String)
}

/// Port of knowledge_chapters.validate_chapter_identity, not a whole-bundle validator.
/// Does not project, repair, reorder, publish or mutate authored content.
enum KnowledgeChapterIdentity {
    private struct Chapter {
        let group: String?
        let node: [String: Any]
    }

    @discardableResult
    static func validate(
        _ output: [String: Any], allowedTimes: Set<Double>? = nil,
        requireThreeLevel: Bool = false
    ) throws -> [String: Any] {
        try validate(output, sourceTimes: allowedTimes?.map { NSNumber(value: $0) },
                     requireThreeLevel: requireThreeLevel)
    }

    /// Exact JSON numeric anchors. A Double set cannot represent integers above 2^53.
    @discardableResult
    static func validate(
        _ output: [String: Any], sourceTimes: [NSNumber]?,
        requireThreeLevel: Bool = false
    ) throws -> [String: Any] {
        guard let mindmap = output["mindmap"] as? [String: Any] else {
            throw KnowledgeChapterError.invalid("Mindmap must be an object")
        }
        let roots = try children(mindmap)
        var chapters: [Chapter] = []
        var groups: [[String: Any]] = []
        for raw in roots {
            guard let node = raw as? [String: Any], let name = node["name"] as? String,
                  nonempty(name) else {
                throw KnowledgeChapterError.invalid("Mindmap chapters must be named objects")
            }
            if node["kind"] as? String == "group" {
                let nested = try children(node)
                guard !nested.isEmpty else {
                    throw KnowledgeChapterError.invalid("Mindmap groups must contain chapters")
                }
                for rawChapter in nested {
                    guard let chapter = rawChapter as? [String: Any], chapter["name"] is String else {
                        throw KnowledgeChapterError.invalid("Mindmap groups must contain named chapters")
                    }
                    chapters.append(Chapter(group: name, node: chapter))
                }
                groups.append(node)
            } else {
                chapters.append(Chapter(group: nil, node: node))
            }
        }
        guard let outline = output["outline"] as? [Any] else {
            throw KnowledgeChapterError.invalid("Outline must be an array")
        }
        guard groups.isEmpty || groups.count == roots.count else {
            throw KnowledgeChapterError.invalid("Grouped and ungrouped chapters cannot be mixed")
        }
        guard outline.count == chapters.count else {
            throw KnowledgeChapterError.invalid("Outline and mindmap chapter counts differ")
        }
        var previous = NSNumber(value: -1)
        for (raw, chapter) in zip(outline, chapters) {
            let node = chapter.node
            guard let item = raw as? [String: Any], let name = node["name"] as? String,
                  nonempty(name) else {
                throw KnowledgeChapterError.invalid("Chapter titles must be nonempty text")
            }
            guard exactText(item["title"], name), equalGroup(item["group"], chapter.group) else {
                throw KnowledgeChapterError.invalid("Outline and mindmap chapter titles/groups differ")
            }
            guard item["preview"] is String else {
                throw KnowledgeChapterError.invalid("Chapter preview must be text")
            }
            let timestamp = node["timestamp"]
            if !isNull(item["start_seconds"]), time(item["start_seconds"]) == nil {
                throw KnowledgeChapterError.invalid("Outline timestamps must be finite nonnegative numbers")
            }
            guard sameValue(timestamp, item["start_seconds"]) else {
                throw KnowledgeChapterError.invalid("Outline and mindmap chapter timestamps differ")
            }
            if !isNull(timestamp) {
                guard let valid = time(timestamp), valid.compare(previous) != .orderedAscending else {
                    throw KnowledgeChapterError.invalid("Chapter timestamps must be finite, nonnegative and ordered")
                }
                if let sourceTimes, !sourceTimes.contains(where: {
                    valid.compare($0) == .orderedSame
                }) {
                    throw KnowledgeChapterError.invalid("Chapter timestamp has no supplied source anchor")
                }
                previous = valid
            }
            guard isNull(node["kind"]) || node["kind"] as? String == "chapter" else {
                throw KnowledgeChapterError.invalid("Nested Part groups or unknown chapter kinds are not supported")
            }
            if requireThreeLevel { try validateThreeLevels(node) }
            else { try validateFacts(node) }
        }
        for group in groups {
            if !isNull(group["timestamp"]), time(group["timestamp"]) == nil {
                throw KnowledgeChapterError.invalid("Part timestamps must be finite nonnegative numbers")
            }
            let first = (try children(group)).first as? [String: Any]
            guard sameValue(group["timestamp"], first?["timestamp"]) else {
                throw KnowledgeChapterError.invalid("Part timestamp must equal its first chapter")
            }
        }
        return output
    }

    private static func children(_ node: [String: Any]) throws -> [Any] {
        guard let value = node["children"] else { return [] }
        guard let array = value as? [Any] else {
            throw KnowledgeChapterError.invalid("Mindmap children must be arrays")
        }
        return array
    }

    private static func validateFacts(_ chapter: [String: Any]) throws {
        // Iterative depth-first traversal preserves Python error order without stack growth.
        var pending = Array(try children(chapter).reversed())
        while let raw = pending.popLast() {
            if let text = raw as? String, nonempty(text) { continue }
            guard let node = raw as? [String: Any], let name = node["name"] as? String,
                  nonempty(name) else {
                throw KnowledgeChapterError.invalid("Mindmap facts must be nonempty text or named objects")
            }
            guard isNull(node["kind"]) else {
                throw KnowledgeChapterError.invalid("Part/chapter markers cannot occur inside chapter facts")
            }
            pending.append(contentsOf: try children(node).reversed())
        }
    }

    private static func validateThreeLevels(_ chapter: [String: Any]) throws {
        let topics = try children(chapter)
        guard !topics.isEmpty else {
            throw KnowledgeChapterError.invalid("Three-level chapters must contain topics")
        }
        for raw in topics {
            guard let topic = raw as? [String: Any], let name = topic["name"] as? String,
                  nonempty(name), isNull(topic["kind"]) else {
                throw KnowledgeChapterError.invalid("Three-level chapters must contain named topic objects")
            }
            let facts = try children(topic)
            guard !facts.isEmpty else {
                throw KnowledgeChapterError.invalid("Three-level topics must contain facts")
            }
            for rawFact in facts {
                if let text = rawFact as? String, nonempty(text) { continue }
                if let fact = rawFact as? [String: Any], let name = fact["name"] as? String,
                   nonempty(name), isNull(fact["kind"]), fact["children"] == nil { continue }
                throw KnowledgeChapterError.invalid("Three-level facts must be leaf text or named leaf objects")
            }
        }
    }

    private static func isNull(_ value: Any?) -> Bool { value == nil || value is NSNull }

    private static func time(_ value: Any?) -> NSNumber? {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite, value.doubleValue >= 0 else { return nil }
        return value
    }

    private static func sameValue(_ left: Any?, _ right: Any?) -> Bool {
        if isNull(left) || isNull(right) { return isNull(left) && isNull(right) }
        guard let left = left as? NSObject, let right = right as? NSObject else { return false }
        return left.isEqual(right)
    }

    private static func equalGroup(_ value: Any?, _ group: String?) -> Bool {
        guard let group else { return isNull(value) }
        return exactText(value, group)
    }

    private static func exactText(_ value: Any?, _ expected: String) -> Bool {
        guard let value = value as? String else { return false }
        // Swift String equality normalizes Unicode; Python chapter identity does not.
        return KnowledgeTextContract.equal(value, expected)
    }

    private static func nonempty(_ text: String) -> Bool {
        // Python str.strip whitespace, including U+001C–001F; no Unicode normalization.
        text.unicodeScalars.contains { !KnowledgeTextContract.isWhitespace($0) }
    }
}
