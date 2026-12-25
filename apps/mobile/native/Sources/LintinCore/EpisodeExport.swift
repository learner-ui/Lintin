import Foundation

public enum EpisodeExportError: Error, Equatable { case unsupported, unavailable }

public struct EpisodeExportFile: Equatable, Sendable {
    public let fileName: String
    public let text: String
}

/// Desktop `asr/faithful.py` rendering and `asr/runner.py` SRT timing, over the device's own transcript.
enum FaithfulMarkdown {
    static let terminal = Set("。！？!?；;，,.…—-")
    static let questionEndings = ["吗", "呢", "吧", "没有", "如何", "为什么", "哪些", "什么"]

    static func finish(_ text: String) -> String {
        let stripped = String(text.reversed().drop(while: { $0.isWhitespace }).reversed())
        let probe = String(stripped.reversed().drop(while: { "\"'”’）)]".contains($0) }).reversed())
        if probe.isEmpty || terminal.contains(probe.last!) { return stripped }
        if questionEndings.contains(where: stripped.hasSuffix) { return stripped + "？" }
        let latin = stripped.filter { $0.isASCII && $0.isLetter }.count
        return stripped + (Double(latin) > Double(stripped.count) / 2 ? "." : "。")
    }

    static func separator(_ previous: String, _ current: String) -> String {
        guard let last = previous.last, let first = current.first else { return "" }
        if "（([{'\"“‘".contains(last) || "。！？；：，、,.!?;:%）)]}'\"”’".contains(first) { return "" }
        return last.isASCII && first.isASCII ? " " : ""
    }

    static func render(title: String, segments: [TranscriptSegment], revisionLabel: String,
                       maxParagraphChars: Int = 260, pauseBreakSeconds: Double = 1.35) -> String {
        var paragraphs: [String] = [], current: [String] = [], currentChars = 0
        var previousEnd: Double?
        for segment in segments {
            let text = segment.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            let pause = previousEnd.map { segment.start - $0 } ?? 0
            if !current.isEmpty && (pause >= pauseBreakSeconds || currentChars + text.count > maxParagraphChars) {
                paragraphs.append(finish(current.joined())); current = []; currentChars = 0
            }
            let joiner = current.isEmpty ? "" : separator(current.last!, text)
            current.append(joiner + text)
            currentChars += joiner.count + text.count
            previousEnd = segment.end
        }
        if !current.isEmpty { paragraphs.append(finish(current.joined())) }
        let note = "只增加标点、分段并应用有证据的明确错词替换；不改写、不概括、不删减原音中的口语词。"
        return "# \(title)\n\n> 版本：\(revisionLabel)\n>\n> \(note)\n\n## 逐字稿\n\n\(paragraphs.joined(separator: "\n\n"))\n"
    }

    static func srtTimestamp(_ seconds: Double) -> String {
        var milliseconds = max(0, Int((seconds * 1000).rounded(.toNearestOrEven)))
        let hours = milliseconds / 3_600_000; milliseconds %= 3_600_000
        let minutes = milliseconds / 60_000; milliseconds %= 60_000
        return String(format: "%02d:%02d:%02d,%03d", hours, minutes, milliseconds / 1000, milliseconds % 1000)
    }

    static func srt(_ segments: [TranscriptSegment]) -> String {
        segments.enumerated().map { "\($0.offset + 1)\n\(srtTimestamp($0.element.start)) --> \(srtTimestamp($0.element.end))\n\($0.element.text)\n" }
            .joined(separator: "\n")
    }
}

extension LibraryDatabase {
    /// Markdown: the displayed transcript (AI faithful projection when published, otherwise raw ASR);
    /// SRT: canonical ASR timings and text. Nothing is generated when the episode has no transcript.
    public func episodeExport(id: Int, kind: String) throws -> EpisodeExportFile {
        guard kind == "markdown" || kind == "srt" else { throw EpisodeExportError.unsupported }
        var file: EpisodeExportFile!
        try transaction {
            guard let summary = try displayTranscript(episodeID: id), let episode = try episode(id: id) else { throw EpisodeExportError.unavailable }
            let displayed = try episodeTranscriptSegments(source: summary)
            let base = String(episode.title.unicodeScalars.filter { !"/\\:*?\"<>|\u{0}".unicodeScalars.contains($0) }.prefix(100))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let name = base.isEmpty ? "episode-\(id)" : base
            if kind == "srt" {
                file = EpisodeExportFile(fileName: name + ".srt", text: FaithfulMarkdown.srt(try rawReadingTranscriptSegments(episodeID: id))); return
            }
            if try correctedTranscript(episodeID: id) != nil {
                // Desktop cleanup_service label for the AI faithful revision.
                file = EpisodeExportFile(fileName: name + ".md", text: FaithfulMarkdown.render(title: episode.title, segments: displayed,
                                                                                               revisionLabel: "AI 忠实校订稿（待人工终校）"))
            } else {
                // The device has no local correction pass: raw ASR is labelled as such, never as a corrected draft.
                file = EpisodeExportFile(fileName: name + ".md", text: FaithfulMarkdown.render(title: episode.title, segments: displayed,
                                                                                               revisionLabel: "ASR 原文稿（未经校订）"))
            }
        }
        return file
    }
}
