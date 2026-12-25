import Foundation

/// Production resolve_spine_evidence. Requires the locked plan and assembled DTO, not a model tree.
/// Returns a new value, including on validation failure; does not publish or own generation/CAS.
enum KnowledgeSpineEvidence {
    static func resolve(_ assembled: [String: Any], raw: [String: Any], plan: KnowledgeSpinePlan,
                        sources: [KnowledgeSpineSupport.Source]) throws -> [String: Any] {
        guard sources.count == plan.segmentCount else {
            throw KnowledgeSpineError.invalid("Spine source count changed after validation")
        }
        guard var mindmap = assembled["mindmap"] as? [String: Any], let roots = mindmap["children"] as? [Any],
              let rawMindmap = raw["mindmap"] as? [String: Any], let rawChapters = rawMindmap["children"] as? [Any],
              rawChapters.count == plan.chapters.count else {
            throw KnowledgeSpineError.invalid("Spine evidence requires aligned assembled and authored chapters")
        }
        var chapterIndex = 0
        func chapter(_ value: Any) throws -> [String: Any] {
            let ci = chapterIndex
            guard ci < plan.chapters.count, var node = value as? [String: Any],
                  let topics = node["children"] as? [Any],
                  let authored = rawChapters[ci] as? [String: Any], let rawTopics = authored["children"] as? [Any],
                  topics.count == plan.chapters[ci].topics.count, rawTopics.count == topics.count else {
                throw KnowledgeSpineError.invalid("Spine evidence requires aligned chapter topics")
            }
            chapterIndex += 1
            node["children"] = try topics.enumerated().map { ti, value -> [String: Any] in
                guard var topic = value as? [String: Any], let facts = topic["children"] as? [Any],
                      let authored = rawTopics[ti] as? [String: Any], let rawFacts = authored["children"] as? [Any] else {
                    throw KnowledgeSpineError.invalid("Spine evidence requires authored fact objects")
                }
                let locked = plan.chapters[ci].topics[ti]
                topic["children"] = try paired(facts, rawFacts) { fact, authored, fi in
                    guard let fact = fact as? [String: Any], let authored = authored as? [String: Any] else {
                        throw KnowledgeSpineError.invalid("Spine evidence requires authored fact objects")
                    }
                    return try KnowledgeSpineSupport.attach(to: fact, authored: authored, field: "fact \(ci)/\(ti)/\(fi)",
                        start: locked.start, end: locked.end, owner: [ci, ti], sources: sources)
                }
                return topic
            }
            return node
        }
        mindmap["children"] = try roots.map { value -> [String: Any] in
            guard var root = value as? [String: Any] else {
                throw KnowledgeSpineError.invalid("Spine evidence requires assembled chapter objects")
            }
            if root["kind"] as? String == "group" {
                guard let children = root["children"] as? [Any], !children.isEmpty else {
                    throw KnowledgeSpineError.invalid("Mindmap groups must contain chapters")
                }
                root["children"] = try children.map(chapter)
                return root
            }
            return try chapter(root)
        }
        guard chapterIndex == plan.chapters.count else {
            throw KnowledgeSpineError.invalid("Spine evidence requires aligned assembled and authored chapters")
        }
        var result = assembled
        result["mindmap"] = mindmap
        for field in ["qa", "keywords", "highlights"] {
            guard let items = assembled[field] as? [Any], let authored = raw[field] as? [Any] else {
                throw KnowledgeSpineError.invalid("Spine evidence \(field) must be arrays")
            }
            result[field] = try paired(items, authored) { item, authored, index in
                guard let item = item as? [String: Any], let authored = authored as? [String: Any] else {
                    throw KnowledgeSpineError.invalid("\(field) requires objects")
                }
                let required = field == "qa" ? ["question", "answer"] : field == "keywords" ? ["term", "description"] : ["text", "reason"]
                guard required.allSatisfy({ key in
                    (item[key] as? String).map { !KnowledgeTextContract.trim($0).isEmpty } == true
                }) else {
                    throw KnowledgeSpineError.invalid("\(field) missing required content")
                }
                var attached = try KnowledgeSpineSupport.attach(to: item, authored: authored, field: "\(field) \(index)",
                    start: 0, end: sources.count - 1, owner: ["episode"], sources: sources)
                if field == "keywords" {
                    attached["keyword"] = attached.removeValue(forKey: "term")
                    attached["explanation"] = attached.removeValue(forKey: "description")
                }
                return attached
            }
        }
        return result
    }

    /// Validate matching pairs in source order, including the original strict-zip error priority.
    private static func paired(_ output: [Any], _ authored: [Any],
                               transform: (Any, Any, Int) throws -> [String: Any]) throws -> [[String: Any]] {
        var result: [[String: Any]] = []
        for index in 0..<max(output.count, authored.count) {
            guard index < output.count else {
                throw KnowledgeSpineError.invalid("zip() argument 2 is longer than argument 1")
            }
            guard index < authored.count else {
                throw KnowledgeSpineError.invalid("zip() argument 2 is shorter than argument 1")
            }
            result.append(try transform(output[index], authored[index], index))
        }
        return result
    }
}
