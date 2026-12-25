import Foundation

/// Only the production normalization/punctuation dependencies of highlight selection.
/// Does not port or enable the unrelated ASR spelling/entity/numeral repair rules.
enum KnowledgeHighlightText {
    private static let closing = Set("，。！？、；：）】》」』”’".unicodeScalars)
    private static let opening = Set("（【《「『“‘".unicodeScalars)
    private static let separators = Set("，。！？、；：:,.!?…—（）()【】《》「」『』“”\"'‘’".unicodeScalars)
    private static let words = try! NSRegularExpression(pattern: "[A-Za-z]+(?:['’][A-Za-z]+)*")
    private static let symbols = try! NSRegularExpression(pattern: #"[%‰]|[+−-](?=\s*\d)"#)
    private static let numbers: NSRegularExpression = {
        let numeral = #"[零〇一二两三四五六七八九幺十百千万亿0-9]+(?:[点.][零〇一二两三四五六七八九幺0-9]+)?"#
        let body = numeral + #"(?:(?:\s*[十百千万亿])(?:\s*"# + numeral + #")?|(?<=[十百千万亿])\s+"# + numeral + #")*"#
        return try! NSRegularExpression(pattern: #"(?:百分之)?"# + body + #"(?:(?:\s*[块元毛角]\s*[零〇一二两三四五六七八九幺0-9]+)+(?:\s*[毛角分])?)?"#)
    }()

    static func isLayout(_ scalar: Unicode.Scalar) -> Bool {
        KnowledgeTextContract.isWhitespace(scalar) || separators.contains(scalar)
    }

    static func normalize(_ value: String) -> String {
        var collapsed = String.UnicodeScalarView()
        var inASCIISpace = false
        for scalar in value.unicodeScalars {
            if [9, 10, 13, 32].contains(scalar.value) {
                if !inASCIISpace { collapsed.append(" ") }
                inASCIISpace = true
            } else {
                collapsed.append(scalar)
                inASCIISpace = false
            }
        }
        var text = KnowledgeTextContract.trim(String(collapsed))
        text = removeSpaces(text) { isCJK($0) && isCJK($1) }
        text = removeSpaces(text) { isCJK($0) && closing.contains($1) }
        text = removeSpaces(text) { closing.contains($0) && isCJK($1) }
        text = removeSpaces(text) { opening.contains($0) && isCJK($1) }
        text = removeSpaces(text) { _, right in closing.contains(right) }
        return KnowledgeTextContract.trim(text)
    }

    private static func isCJK(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0x3040...0x30FF, 0xAC00...0xD7AF: return true
        default: return false
        }
    }

    private static func removeSpaces(_ text: String, when shouldRemove: (Unicode.Scalar, Unicode.Scalar) -> Bool) -> String {
        let source = Array(text.unicodeScalars)
        var result = String.UnicodeScalarView()
        var index = 0
        while index < source.count {
            guard KnowledgeTextContract.isWhitespace(source[index]) else {
                result.append(source[index]); index += 1; continue
            }
            let start = index
            while index < source.count && KnowledgeTextContract.isWhitespace(source[index]) { index += 1 }
            if start == 0 || index == source.count || !shouldRemove(source[start - 1], source[index]) {
                result.append(contentsOf: source[start..<index])
            }
        }
        return String(result)
    }

    /// Mirrors _highlight_punctuation_is_lossless, including distinct English word boundaries.
    static func punctuationIsLossless(source: String, target: String) -> Bool {
        let sourceWords = matches(words, source.replacingOccurrences(of: "’", with: "'"))
        let targetWords = matches(words, target.replacingOccurrences(of: "’", with: "'"))
        guard exact(sourceWords, targetWords) else { return false }
        let left = KnowledgeTextContract.compact(source)
        let right = KnowledgeTextContract.compact(target)
        guard exact(matches(numbers, left), matches(numbers, right)),
              exact(matches(symbols, left), matches(symbols, right)) else { return false }
        // The Python dependency receives already whitespace-free strings here.
        // Python \w is Unicode letters/numbers/underscore, not ICU marks/join controls.
        return KnowledgeTextContract.equal(wordContent(left), wordContent(right))
    }

    private static func wordContent(_ text: String) -> String {
        String(String.UnicodeScalarView(text.unicodeScalars.filter { scalar in
            if isLayout(scalar) || scalar == "-" { return false }
            if scalar == "_" { return true }
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber: return true
            default: return false
            }
        }))
    }

    private static func matches(_ expression: NSRegularExpression, _ value: String) -> [String] {
        let text = value as NSString
        return expression.matches(in: value, range: NSRange(location: 0, length: text.length)).map {
            text.substring(with: $0.range)
        }
    }

    private static func exact(_ left: [String], _ right: [String]) -> Bool {
        left.count == right.count && zip(left, right).allSatisfy { KnowledgeTextContract.equal($0, $1) }
    }
}
