import Foundation

/// Web asr/normalizer.py sentence_segments_from_words. Provider turns can span
/// an entire episode; only immutable word timestamps determine sentence times.
enum ASRSentenceSegments {
    struct Word {
        let text: String
        let start: Double
        let end: Double
        let speaker: String?
        var kind = "word"
        var spacing: Bool { kind.lowercased() == "spacing" || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        var punctuation: Bool { kind.lowercased() == "punctuation" || matches(#"^[\W_]+$"#, text.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }
    private static let terminal = #"(?:[.!?。！？]+|[-—–]{1,2})["'”’）)\]]*$"#
    private static let clause = #"[,;:，；：]["'”’）)\]]*$"#
    private static func matches(_ pattern: String, _ text: String) -> Bool { text.range(of: pattern, options: .regularExpression) != nil }
    private static func hasCJK(_ text: String) -> Bool {
        text.unicodeScalars.contains { (0x3400...0x9fff).contains($0.value) || (0x3040...0x30ff).contains($0.value) || (0xac00...0xd7af).contains($0.value) }
    }
    private static func render(_ words: [Word]) -> String {
        let spaced = words.contains(where: \.spacing)
        var text = ""
        for word in words {
            if spaced || text.isEmpty || word.punctuation || word.text.first.map({ "'’”)]}，。！？；：,.!?;:%".contains($0) }) == true {
                text += word.text
            } else { text += " " + word.text }
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func build(_ words: [Word], reading: Bool = false) throws -> [ASRSpan] {
        var result: [ASRSpan] = [], current: [Word] = []
        var speaker: String?, previousEnd: Double?
        var lexical = 0, previousStart = 0.0
        func flush(_ count: Int? = nil) {
            let split = count ?? current.count
            let flushed = Array(current.prefix(split)), content = flushed.filter { !$0.spacing }
            let text = render(flushed)
            if !text.isEmpty, let first = content.first, let last = content.last, last.end >= first.start {
                result.append(.init(start: first.start, end: max(last.end, first.start + 0.001), text: text, speaker: speaker))
            }
            current = Array(current.dropFirst(split))
            while current.first?.spacing == true { current.removeFirst() }
            speaker = current.first(where: { !$0.spacing })?.speaker
            lexical = current.filter { !$0.spacing && !$0.punctuation }.count
        }
        for word in words {
            guard word.start.isFinite, word.end.isFinite, word.start >= previousStart, word.end >= word.start else {
                throw ASRTransportError.invalidResponse
            }
            previousStart = word.start
            if word.spacing && current.isEmpty { continue }
            let nextSpeaker = word.speaker ?? speaker
            if !word.spacing {
                let gap = previousEnd.map { max(0, word.start - $0) } ?? 0
                let text = render(current)
                let changed = !current.isEmpty && speaker != nil && nextSpeaker != nil && nextSpeaker != speaker
                let spokenPause = reading && gap >= 0.65 && (hasCJK(text) ? text.filter { !$0.isWhitespace }.count >= 16 : lexical >= 8)
                let pause = !current.isEmpty && (spokenPause || gap >= 1.5 || (gap >= 0.55 && (matches(terminal, text) || matches(clause, text))))
                if changed || pause { flush() }
                if current.isEmpty { speaker = nextSpeaker }
            }
            current.append(word)
            if word.spacing { continue }
            if !word.punctuation { lexical += 1 }
            previousEnd = word.end
            let text = render(current), start = current.first(where: { !$0.spacing })?.start ?? word.start
            let duration = word.end - start
            // Reading cues may use corrected punctuation and shorter attention spans;
            // canonical ASR segmentation retains its existing contract.
            let characters = text.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }.count
            let cjk = hasCJK(text)
            let readingClause = reading && (cjk ? characters >= 18 : lexical >= 10)
            let wordLimit = reading && !cjk ? 28 : 48
            if matches(terminal, text) || ((duration >= (reading ? 6 : 10) || readingClause) && matches(clause, text)) { flush() }
            else if duration >= (reading ? 12 : 20) || lexical >= wordLimit || (reading && cjk && characters >= 64) {
                var seen = 0, boundary: Int?
                for (index, item) in current.enumerated() {
                    if !item.spacing && !item.punctuation { seen += 1 }
                    if seen >= 12 && matches(clause, item.text.trimmingCharacters(in: .whitespacesAndNewlines)) { boundary = index + 1 }
                }
                flush(boundary)
            }
        }
        flush()
        return result
    }
}
