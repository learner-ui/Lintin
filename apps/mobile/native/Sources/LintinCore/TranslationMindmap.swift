import Foundation

/// Node text is model-owned; paths, nesting, kinds and timestamps are source-owned.
enum TranslationMindmap {
    static func nodes(_ tree: PromptInputJSON, path: String = "0") -> [[String: String]] {
        if case let .string(text) = tree { return [["id": path, "text": text]] }
        guard case .object = tree else { return [] }
        let text = EpisodeTranslationOutput.fallback(nil, tree["name"])
        return [["id": path, "text": text]] + EpisodeTranslationOutput.items(tree["children"]).enumerated().flatMap {
            nodes($0.element, path: "\(path).\($0.offset)")
        }
    }

    static func untranslated(_ source: String, _ target: String, language: String) -> Bool {
        let value = target.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty { return !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let cjk = source.unicodeScalars.filter {
            (0x3400...0x9fff).contains($0.value) || (0x3040...0x30ff).contains($0.value) || (0xac00...0xd7af).contains($0.value)
        }.count
        return language == "en" && value == source.trimmingCharacters(in: .whitespacesAndNewlines) && cjk >= 2
    }

    static func complete(_ source: PromptInputJSON, _ translated: Any?, language: String) -> Bool {
        let expected = nodes(source)
        if expected.isEmpty { return true }
        guard let translated, JSONSerialization.isValidJSONObject(translated),
              let data = try? JSONSerialization.data(withJSONObject: translated),
              let tree = try? PromptInputJSON.parse(String(decoding: data, as: UTF8.self)) else { return false }
        let actual = nodes(tree)
        return actual.count == expected.count && zip(expected, actual).allSatisfy {
            $0["id"] == $1["id"] && !untranslated($0["text"] ?? "", $1["text"] ?? "", language: language)
        }
    }

    static func project(_ source: PromptInputJSON, labels value: Any, language: String) throws -> Any {
        let expected = nodes(source)
        guard let items = value as? [[String: Any]], items.count == expected.count else { throw EpisodeTranslationError.incompleteMindmap }
        var labels: [String: String] = [:]
        for item in items {
            guard let id = item["id"] as? String, let text = EpisodeTranslationOutput.text(item["text"]), labels[id] == nil else {
                throw EpisodeTranslationError.incompleteMindmap
            }
            labels[id] = text
        }
        guard Set(labels.keys) == Set(expected.compactMap { $0["id"] }), expected.allSatisfy({
            !untranslated($0["text"] ?? "", labels[$0["id"] ?? ""] ?? "", language: language)
        }) else { throw EpisodeTranslationError.incompleteMindmap }
        func tree(_ source: PromptInputJSON, _ path: String) throws -> Any {
            if case .string = source { return labels[path] ?? "" }
            let data = Data(source.encoded().utf8)
            var result = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            result["name"] = labels[path]
            result["children"] = try EpisodeTranslationOutput.items(source["children"]).enumerated().map { try tree($0.element, "\(path).\($0.offset)") }
            return result
        }
        return try tree(source, "0")
    }
}
