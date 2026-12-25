import Foundation

/// Production map/reduce eight-field shape only, not evidence or semantic validation.
enum KnowledgeOutputShape {
    static let fields = [
        "summary", "takeaways", "outline", "mindmap", "keywords", "highlights", "qa", "coverage"
    ]

    @discardableResult
    static func validate(_ raw: Any) throws -> [String: Any] {
        guard let output = raw as? [String: Any] else {
            throw KnowledgeSpineError.invalid("Knowledge map output must be a JSON object")
        }
        let missing = fields.filter { output[$0] == nil }
        guard missing.isEmpty else {
            throw KnowledgeSpineError.invalid("Knowledge map output is missing fields: \(missing.joined(separator: ", "))")
        }
        guard output["summary"] is String else {
            throw KnowledgeSpineError.invalid("Knowledge map summary must be text")
        }
        for field in fields.dropFirst() {
            if field == "mindmap" {
                guard output[field] is [String: Any] else {
                    throw KnowledgeSpineError.invalid("Knowledge map mindmap must be an object")
                }
            } else if !(output[field] is [Any]) {
                throw KnowledgeSpineError.invalid("Knowledge map \(field) must be an array")
            }
        }
        return output
    }
}
