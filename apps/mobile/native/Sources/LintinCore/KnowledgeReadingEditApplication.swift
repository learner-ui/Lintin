import Foundation

/// Applies validated editor output only; does not edit transcripts or publish AI bundles.
enum KnowledgeReadingEditApplication {
    static func apply(draft: [String: Any], plan: [String: Any], edits: [[String: Any]]) throws -> ([String: Any], [String: Any]) {
        var result = draft, finalPlan = plan
        for edit in edits {
            guard let id = edit["id"] as? String, let content = edit["content"] as? [String: Any] else {
                throw KnowledgeSpineError.invalid("Reading application requires validated edits")
            }
            let parts = id.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
            let indices = parts.dropFirst().compactMap(Int.init)
            guard let kind = parts.first, indices.count == parts.count - 1, indices.allSatisfy({ $0 >= 0 }) else {
                throw KnowledgeSpineError.invalid("Reading application requires a valid item identity")
            }
            let path: [(String, Int)]
            switch kind {
            case "chapter" where indices.count == 1: path = [("chapters", indices[0])]
            case "topic" where indices.count == 2: path = [("chapters", indices[0]), ("topics", indices[1])]
            case "fact" where indices.count == 3: path = [("children", indices[0]), ("children", indices[1]), ("children", indices[2])]
            case let field where ["takeaways", "qa", "keywords", "highlights"].contains(field) && indices.count == 1:
                path = [(kind, indices[0])]
            default: throw KnowledgeSpineError.invalid("Reading application requires a valid item identity")
            }
            var changes = content
            if kind != "chapter" && kind != "topic" {
                guard let selected = edit["source_indices"] as? [Any] else {
                    throw KnowledgeSpineError.invalid("Reading application requires validated source indices")
                }
                changes["source_indices"] = selected
            }
            if kind == "chapter" || kind == "topic" {
                finalPlan = try updating(finalPlan, path: path[...], changes: changes)
            } else if kind == "fact" {
                guard let mindmap = result["mindmap"] as? [String: Any] else {
                    throw KnowledgeSpineError.invalid("Reading application requires a mindmap")
                }
                result["mindmap"] = try updating(mindmap, path: path[...], changes: changes)
            } else { result = try updating(result, path: path[...], changes: changes) }
        }
        guard let chapters = finalPlan["chapters"] as? [[String: Any]], chapters.allSatisfy({ $0["preview"] is String }) else {
            throw KnowledgeSpineError.invalid("Reading application requires chapter previews")
        }
        result["chapter_previews"] = chapters.map { $0["preview"]! }
        return (result, finalPlan)
    }

    private static func updating(_ node: [String: Any], path: ArraySlice<(String, Int)>, changes: [String: Any]) throws -> [String: Any] {
        guard let (key, index) = path.first else { return node.merging(changes) { _, new in new } }
        guard var children = node[key] as? [[String: Any]], children.indices.contains(index) else {
            throw KnowledgeSpineError.invalid("Reading application target does not exist")
        }
        children[index] = try updating(children[index], path: path.dropFirst(), changes: changes)
        var result = node; result[key] = children
        return result
    }
}
