import Foundation

/// Rebuild reading cues from immutable provider word clocks. Canonical source
/// rows and published corrections/evidence are never renumbered or overwritten.
enum TranscriptTimingProjection {
    static let version = "asr-word-reading-v4-clause-cues"
    enum Issue: String, Error, Sendable { case missingWordTimes, sourceCoverage, correctionAlignment }
    struct Row: Sendable {
        let sourceIndex: Int
        let start: Double, end: Double
        var text: String
        let speaker: String?
    }

    static func needed(_ rows: [TranscriptSegment]) -> Bool {
        rows.contains { $0.end - $0.start > 12 || $0.text.unicodeScalars.count > 32
            || $0.text.filter { ".!?。！？".contains($0) }.count > 1 }
    }

    static func build(raw: Data, provider: ProviderKind, canonical: [TranscriptSegment],
                      corrected: [String]?) throws -> [Row] {
        guard corrected == nil || corrected?.count == canonical.count else { throw Issue.correctionAlignment }
        let words: [ASRSentenceSegments.Word]
        do {
            let timed = try ASRResponseParser.timedWords(raw, provider: provider)
            _ = try ASRSentenceSegments.build(timed) // validate clocks before projecting
            words = timed.filter { !$0.spacing }
        } catch { throw Issue.missingWordTimes }
        guard !words.isEmpty, words.count >= canonical.count else { throw Issue.missingWordTimes }
        var cursor = 0, output: [Row] = [], alignmentFallback = false
        for (index, original) in canonical.enumerated() {
            let first = cursor, expectedCharacters = compact(original.text).count
            var coveredCharacters = 0
            while cursor < words.count, coveredCharacters < expectedCharacters {
                guard words[cursor].start >= original.start - 0.001,
                      words[cursor].end <= original.end + 0.001 else { throw Issue.sourceCoverage }
                coveredCharacters += compact(words[cursor].text).count
                cursor += 1
            }
            let timed = Array(words[first..<cursor])
            guard !timed.isEmpty,
                  compact(timed.map(\.text).joined()) == compact(original.text) else { throw Issue.sourceCoverage }
            let text = corrected?[index] ?? original.text
            let pieces: [String]
            do { pieces = try align(original: original.text, displayed: text, parts: timed.map(\.text)) }
            catch Issue.correctionAlignment {
                // A locally rewritten short sentence cannot invalidate other
                // independently aligned cues. Retain this exact original clock.
                alignmentFallback = true
                output.append(.init(sourceIndex: original.index, start: original.start, end: original.end, text: text, speaker: original.speaker))
                continue
            }
            let displayedWords = zip(timed, pieces).map { part, piece in
                ASRSentenceSegments.Word(text: piece, start: part.start, end: part.end, speaker: part.speaker ?? original.speaker)
            }
            let cues = try ASRSentenceSegments.build(displayedWords, reading: true)
            var pieceIndex = 0
            for cue in cues {
                let beginning = pieceIndex, expected = compact(cue.text).count
                var covered = 0
                while pieceIndex < pieces.count, covered < expected {
                    covered += compact(pieces[pieceIndex]).count; pieceIndex += 1
                }
                guard covered == expected else { throw Issue.correctionAlignment }
                output.append(.init(sourceIndex: original.index, start: cue.start, end: cue.end,
                    text: pieces[beginning..<pieceIndex].joined(), speaker: cue.speaker))
            }
            if pieceIndex < pieces.count {
                guard pieces[pieceIndex...].allSatisfy({ compact($0).isEmpty }), !output.isEmpty else { throw Issue.correctionAlignment }
                output[output.count - 1].text += pieces[pieceIndex...].joined()
            }
        }
        guard cursor == words.count, output.count >= canonical.count else { throw Issue.sourceCoverage }
        if alignmentFallback && output.count == canonical.count { throw Issue.correctionAlignment }
        return output
    }

    private static func compact(_ value: String) -> [UInt32] {
        value.unicodeScalars.filter { !KnowledgeTextContract.isWhitespace($0) }.map(\.value)
    }

    /// Map word-derived source boundaries through trusted saved corrections.
    /// Inserted punctuation belongs to the preceding cue; no time interpolation.
    /// Character matching must remain high, otherwise leave the saved text intact.
    static func align(original: String, displayed: String, parts: [String]) throws -> [String] {
        let source = compact(original), targetChars = Array(displayed.unicodeScalars)
        let targetPositions = targetChars.indices.filter { !KnowledgeTextContract.isWhitespace(targetChars[$0]) }
        let target = targetPositions.map { targetChars[$0].value }
        guard !source.isEmpty, !target.isEmpty, parts.flatMap(compact) == source else { throw Issue.correctionAlignment }
        var removed = Set<Int>(), inserted = Set<Int>()
        if source != target {
            guard source.count <= 20_000, target.count <= 20_000,
                  Double(min(source.count, target.count)) / Double(max(source.count, target.count)) >= 0.75 else { throw Issue.correctionAlignment }
            let difference = target.difference(from: source)
            for change in difference {
                switch change {
                case .remove(let offset, _, _): removed.insert(offset)
                case .insert(let offset, _, _): inserted.insert(offset)
                }
            }
            let retained = source.count - removed.count
            guard Double(retained) / Double(max(source.count, target.count)) >= 0.75 else { throw Issue.correctionAlignment }
        }
        var boundaries = Array(repeating: 0, count: source.count + 1), next = 0
        for index in 0...source.count {
            while next < target.count, inserted.contains(next) { next += 1 }
            boundaries[index] = next
            if index < source.count, !removed.contains(index) {
                guard next < target.count, source[index] == target[next] else { throw Issue.correctionAlignment }
                next += 1
            }
        }
        boundaries[0] = 0
        guard next == target.count else { throw Issue.correctionAlignment }
        var consumed = 0, start = 0, pieces: [String] = []
        for part in parts {
            consumed += compact(part).count
            let targetEnd = boundaries[consumed]
            let end = targetEnd == target.count ? targetChars.count : targetPositions[targetEnd]
            guard end >= start else { throw Issue.correctionAlignment }
            pieces.append(String(String.UnicodeScalarView(targetChars[start..<end])))
            start = end
        }
        guard pieces.joined() == displayed else { throw Issue.correctionAlignment }
        return pieces
    }
}
