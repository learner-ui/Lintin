import Foundation

/// Segment-preserving replay shares existing normalization, but keeps the cleanup
/// punctuation contract distinct from the stricter quote/highlight contract.
enum TranscriptCleanupText {
    typealias N = TranscriptCleanupNumbers
    static func punctuation(_ source: String, _ target: String) -> Bool {
        guard N.matches(N.pattern,source).map(N.compact) == N.matches(N.pattern,target).map(N.compact),
              N.matches(#"[%‰]|[+−-](?=\s*\d)"#,source) == N.matches(#"[%‰]|[+−-](?=\s*\d)"#,target) else { return false }
        func strip(_ text: String) -> String {
            var value = N.replace(#"\s*[，。！？、；：,.!?…—\-（）()【】《》「」『』“”"'‘’]\s*"#,text,"")
            value = N.replace("(?<=["+N.han+"])\\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\\s+(?=["+N.han+"])",value,"")
            return String(String.UnicodeScalarView(value.unicodeScalars.filter { scalar in
                if scalar == "_" || KnowledgeTextContract.isWhitespace(scalar) { return true }
                switch scalar.properties.generalCategory {
                case .uppercaseLetter,.lowercaseLetter,.titlecaseLetter,.modifierLetter,.otherLetter,.decimalNumber,.letterNumber,.otherNumber:return true
                default:return false
                }
            }))
        }
        return KnowledgeTextContract.equal(strip(source),strip(target))
    }
    static func tokenMerge(_ source: String, _ target: String) -> Bool {
        let a = N.compact(KnowledgeHighlightText.normalize(N.format(source).0)), b = N.compact(KnowledgeHighlightText.normalize(N.format(target).0))
        return !a.isEmpty && a.folding(options:.caseInsensitive,locale:Locale(identifier:"en_US_POSIX")) == b.folding(options:.caseInsensitive,locale:Locale(identifier:"en_US_POSIX"))
    }
    static func replay(_ candidate: String, _ changes: [[String:Any]]) -> String? {
        var working = KnowledgeHighlightText.normalize(candidate)
        for c in changes {
            let source = KnowledgeHighlightText.normalize(c["source"] as? String ?? ""), target = KnowledgeHighlightText.normalize(c["target"] as? String ?? ""), type = c["type"] as? String ?? ""
            guard !source.isEmpty, !target.isEmpty, !KnowledgeTextContract.equal(source,target) else { return nil }
            guard let range = working.range(of: source,options:.literal) else {
                if type == "punctuation" && punctuation(working,source) { working = target;continue }
                if N.compact(working).range(of:N.compact(target),options:.literal) != nil { continue };return nil
            }
            if ["entity","homophone","token_merge"].contains(type) { working = working.replacingOccurrences(of:source,with:target,options:.literal) }
            else { working.replaceSubrange(range,with:target) }
        }
        return working
    }
}
