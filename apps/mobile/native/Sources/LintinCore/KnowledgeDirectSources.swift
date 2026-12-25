import CoreFoundation
import Foundation

/// The non-Gemini production source contract: parsed faithful sections, unique
/// corrected-text excerpts, and complete usable boundary times. No generated headings.
enum KnowledgeDirectSources {
    static func sections(_ transcript: String) -> [KnowledgeMapChunks.Section] {
        var titleSeen = false, titles: [String] = [], paragraphs: [[String]] = [], lines: [String] = []
        func flush() {
            if !lines.isEmpty, !paragraphs.isEmpty { paragraphs[paragraphs.count - 1].append(lines.joined(separator: " ")) }
            lines = []
        }
        let separators = CharacterSet(charactersIn: "\n\r\u{000B}\u{000C}\u{001C}\u{001D}\u{001E}\u{0085}\u{2028}\u{2029}")
        for raw in transcript.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: separators) {
            let line = KnowledgeTextContract.trim(raw)
            if line.hasPrefix("# "), !titleSeen { titleSeen = true; continue }
            if line.hasPrefix("### ") {
                flush(); titles.append(KnowledgeTextContract.trim(String(line.dropFirst(4)))); paragraphs.append([]); continue
            }
            if line.hasPrefix(">") || line.hasPrefix("## ") { continue }
            if line.isEmpty { flush(); continue }
            if titles.isEmpty { titles.append("开场"); paragraphs.append([]) }
            lines.append(line)
        }
        flush()
        return zip(titles, paragraphs).map { .init(title: $0, paragraphs: $1) }
    }

    static func contentSections(_ sections: [KnowledgeMapChunks.Section]) -> [KnowledgeMapChunks.Section] {
        let populated = sections.filter { $0.paragraphs.contains { !KnowledgeTextContract.trim($0).isEmpty } }
        let named = populated.filter { $0.title != "开场" }
        return named.isEmpty ? populated.map { .init(title: $0.title == "开场" || $0.title.isEmpty ? "逐字稿正文" : $0.title, paragraphs: $0.paragraphs) } : named
    }

    static func anchors(_ sources: [KnowledgeSpineSupport.Source], transcript: String) -> [[String: Any]] {
        let scalars = Array(transcript.unicodeScalars)
        let positions = scalars.indices.filter { !KnowledgeTextContract.isWhitespace(scalars[$0]) }
        let compact = String(String.UnicodeScalarView(positions.map { scalars[$0] }))
        var anchors: [[String: Any]] = []
        for source in sources {
            guard validTime(source.startSeconds) else { continue }
            let key = String(String.UnicodeScalarView(source.text.unicodeScalars.filter { !KnowledgeTextContract.isWhitespace($0) }.prefix(32)))
            guard key.unicodeScalars.count >= 8, let range = compact.range(of: key, options: .literal),
                  compact.range(of: key, options: .literal, range: compact.unicodeScalars.index(after: range.lowerBound)..<compact.endIndex) == nil else { continue }
            let offset = compact.unicodeScalars.distance(from: compact.startIndex, to: range.lowerBound)
            let end = offset + key.unicodeScalars.count - 1
            var anchor: [String: Any] = ["start_seconds": source.startSeconds,
                "text": String(String.UnicodeScalarView(scalars[positions[offset]...positions[end]]))]
            if !KnowledgeTextContract.trim(source.id).isEmpty { anchor["segment_id"] = KnowledgeTextContract.trim(source.id) }
            anchors.append(anchor)
        }
        let step = max(1, (anchors.count + 199) / 200)
        return stride(from: 0, to: anchors.count, by: step).map { anchors[$0] }
    }

    static func timeAnchors(_ sources: [KnowledgeSpineSupport.Source]) -> [[String: Any]] {
        sources.compactMap { source in
            guard validTime(source.startSeconds) else { return nil }
            var count = 0, text = ""
            for scalar in KnowledgeTextContract.trim(source.text).unicodeScalars {
                text.unicodeScalars.append(scalar)
                if !KnowledgeTextContract.isWhitespace(scalar) { count += 1 }
                if count >= 64 { break }
            }
            guard count >= 8 else { return nil }
            return ["start_seconds": source.startSeconds, "text": KnowledgeTextContract.trim(text)]
        }
    }

    static func metadata(_ input: KnowledgeSpineGeneration.Input, sections: [KnowledgeMapChunks.Section]) throws -> [String: Any] {
        let content = contentSections(sections)
        guard !content.isEmpty else { throw KnowledgeSpineError.invalid("Transcript has no knowledge content") }
        var meta = input.sourceMeta
        // No desktop heading-audit file exists on device. Never fabricate a timestamp.
        meta["heading_timestamps"] = sections.filter { $0.title != "开场" }.map { ["title": $0.title, "start_seconds": NSNull()] as [String: Any] }
        meta["transcript_anchors"] = anchors(input.sources, transcript: input.transcript)
        meta["source_time_anchors"] = timeAnchors(input.sources)
        meta["knowledge_scope"] = ["mode": "full_corrected_transcript", "section_count": content.count,
            "sent_character_count": input.transcript.unicodeScalars.count, "full_transcript_sent": true,
            "coverage_mode": "whole_episode", "required_sections": content.map(\.title)] as [String: Any]
        return meta
    }

    static func times(_ metadata: [String: Any]) -> [NSNumber] {
        ["heading_timestamps", "transcript_anchors", "source_time_anchors"].flatMap { key in
            (metadata[key] as? [[String: Any]] ?? []).compactMap { $0["start_seconds"] as? NSNumber }
        }
    }

    private static func validTime(_ value: Any) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
        return number.doubleValue.isFinite && number.doubleValue >= 0
    }
}
