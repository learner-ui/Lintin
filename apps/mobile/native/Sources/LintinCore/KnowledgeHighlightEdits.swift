import Foundation

/// Replay edits on a reading copy. Audit offsets address the copy before each edit.
enum KnowledgeHighlightEdits {
    static func punctuate(_ original: String, edits value: Any) throws -> String {
        guard let edits = value as? [Any] else {
            throw KnowledgeSpineError.invalid("Highlight punctuation edits must be an array")
        }
        var text = Array(original.unicodeScalars)
        for value in edits {
            guard let edit = value as? [String: Any], Set(edit.keys) == ["after", "mark"] else {
                throw KnowledgeSpineError.invalid("Punctuation edit requires after and mark")
            }
            guard let anchor = edit["after"] as? String, !anchor.isEmpty,
                  let mark = edit["mark"] as? String, mark.unicodeScalars.count <= 3,
                  mark.unicodeScalars.allSatisfy(KnowledgeHighlightText.isLayout),
                  matches(Array(anchor.unicodeScalars), in: text).count == 1 else {
                throw KnowledgeSpineError.invalid("Punctuation needs a unique exact source anchor and separator")
            }
            var start = matches(Array(anchor.unicodeScalars), in: text)[0] + anchor.unicodeScalars.count
            while start > 0 && KnowledgeHighlightText.isLayout(text[start - 1]) { start -= 1 }
            var end = start
            while end < text.count && KnowledgeHighlightText.isLayout(text[end]) { end += 1 }
            var replacement = Array(mark.unicodeScalars)
            if start > 0 && end < text.count && asciiAlnum(text[start - 1]) && asciiAlnum(text[end])
                && (replacement.last.map { !KnowledgeTextContract.isWhitespace($0) } ?? true) {
                replacement.append(" ")
            }
            text.replaceSubrange(start..<end, with: replacement)
        }
        let result = String(String.UnicodeScalarView(text))
        guard KnowledgeHighlightText.punctuationIsLossless(source: original, target: result) else {
            throw KnowledgeSpineError.invalid("Punctuation edits change source words or numeric meaning")
        }
        return result
    }

    static func clean(_ original: String, edits value: Any) throws -> (String, [[String: Any]]) {
        guard let edits = value as? [Any] else {
            throw KnowledgeSpineError.invalid("Highlight cleanup edits must be an array")
        }
        var text = Array(original.unicodeScalars)
        var audit: [[String: Any]] = []
        for value in edits {
            guard var edit = value as? [String: Any],
                  Set(edit.keys).isSubset(of: ["source", "target", "kind", "occurrence"]) else {
                throw KnowledgeSpineError.invalid("Highlight cleanup needs source, target, kind and optional occurrence")
            }
            guard let source = edit["source"] as? String, !source.isEmpty,
                  let target = edit["target"] as? String else {
                throw KnowledgeSpineError.invalid("Highlight cleanup needs exact source and target strings")
            }
            let needle = Array(source.unicodeScalars)
            let positions = matches(needle, in: text)
            guard let occurrence = try? KnowledgeSpinePlan.sourceIndex(edit["occurrence"] ?? 1,
                    field: "highlight occurrence", count: positions.count + 1),
                  occurrence >= 1, occurrence <= positions.count,
                  positions.count <= 1 || edit["occurrence"] != nil else {
                throw KnowledgeSpineError.invalid("Highlight cleanup source must match uniquely or specify occurrence")
            }
            let start = positions[occurrence - 1], end = start + needle.count
            if (asciiAlpha(needle[0]) && start > 0 && asciiAlpha(text[start - 1]))
                || (asciiAlpha(needle[needle.count - 1]) && end < text.count && asciiAlpha(text[end])) {
                throw KnowledgeSpineError.invalid("Highlight cleanup cannot remove part of an English word")
            }
            let sourceKey = source.unicodeScalars.filter { !KnowledgeHighlightText.isLayout($0) }
            let targetKey = target.unicodeScalars.filter { !KnowledgeHighlightText.isLayout($0) }
            let targetString = String(String.UnicodeScalarView(targetKey))
            let allowed: Bool
            switch edit["kind"] as? String {
            case "filler":
                let words = source.replacingOccurrences(of: #"[^A-Za-z\u3400-\u9fff]+"#, with: " ", options: .regularExpression)
                allowed = ["uh", "um", "er", "erm", "you know", "i mean", "like", "嗯", "呃", "啊"]
                    .contains(KnowledgeTextContract.trim(words).lowercased()) && targetKey.isEmpty
                    && source.range(of: #"[0-9%‰+−]"#, options: .regularExpression) == nil
            case "repetition":
                let protected = String(String.UnicodeScalarView(sourceKey))
                    .range(of: #"[0-9零一二三四五六七八九十百千万亿]|不|没|未|无"#, options: .regularExpression) != nil
                allowed = !targetKey.isEmpty && !protected
                    && !["not", "no", "never", "only", "may", "might", "must"].contains(targetString.lowercased())
                    && [2, 3].contains { count in
                        sourceKey.elementsEqual(Array(String(repeating: targetString, count: count).unicodeScalars))
                    }
            case "word_boundary":
                allowed = sourceKey.elementsEqual(targetKey) && isAcronym(target)
                    && !KnowledgeTextContract.equal(source, target)
                    && source.unicodeScalars.contains(where: KnowledgeTextContract.isWhitespace)
            default: allowed = false
            }
            guard allowed else {
                throw KnowledgeSpineError.invalid("Highlight cleanup may only remove fillers/repeated words or join acronym fragments")
            }
            var replacement = Array(target.unicodeScalars)
            if replacement.isEmpty && start > 0 && end < text.count
                && alnum(text[start - 1]) && alnum(text[end])
                && (text[start - 1].isASCII || text[end].isASCII) {
                replacement.append(" ")
            }
            text.replaceSubrange(start..<end, with: replacement)
            edit["start_character"] = start
            edit["end_character"] = end
            audit.append(edit)
        }
        return (KnowledgeHighlightText.normalize(String(String.UnicodeScalarView(text))), audit)
    }

    static func isAcronym(_ text: String) -> Bool {
        (2...8).contains(text.unicodeScalars.count) && text.unicodeScalars.allSatisfy { (65...90).contains($0.value) }
    }

    private static func asciiAlpha(_ scalar: Unicode.Scalar) -> Bool {
        (65...90).contains(scalar.value) || (97...122).contains(scalar.value)
    }

    private static func asciiAlnum(_ scalar: Unicode.Scalar) -> Bool {
        asciiAlpha(scalar) || (48...57).contains(scalar.value)
    }

    private static func alnum(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber: return true
        default: return false
        }
    }

    /// Python str.count/re.finditer semantics: exact, non-overlapping codepoint matches.
    private static func matches(_ needle: [Unicode.Scalar], in text: [Unicode.Scalar]) -> [Int] {
        guard !needle.isEmpty, needle.count <= text.count else { return [] }
        var result: [Int] = [], index = 0
        while index <= text.count - needle.count {
            if text[index..<(index + needle.count)].elementsEqual(needle) {
                result.append(index); index += needle.count
            } else { index += 1 }
        }
        return result
    }
}
