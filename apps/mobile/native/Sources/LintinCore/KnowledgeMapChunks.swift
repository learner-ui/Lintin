import CoreFoundation
import Foundation

/// Production knowledge_pipeline's character packing, NOT a model token budget.
/// Input sections are parsed faithful transcript strings; no model/text rewriting.
enum KnowledgeMapChunks {
    struct Section {
        let title: String
        let paragraphs: [String]
    }

    struct Heading {
        let title: String
        let startSeconds: Any
    }

    struct Piece {
        let title: String
        let sectionOrder: Int
        let paragraphIndex: Int
        let pieceIndex: Int
        let startSeconds: Any
        let text: String

        var metadata: [String: Any] {
            ["section_title": title, "section_order": sectionOrder,
             "paragraph_index": paragraphIndex, "piece_index": pieceIndex,
             "start_seconds": startSeconds]
        }
        var json: [String: Any] {
            var value = metadata
            value["text"] = text
            return value
        }
    }

    struct Chunk {
        let index: Int
        let pieces: [Piece]
        let text: String
        let characterCount: Int

        func payload(count: Int) -> [String: Any] {
            ["chunk_index": index, "chunk_count": count, "char_count": characterCount,
             "sections": pieces.map { $0.metadata }, "transcript": text]
        }
    }

    static func build(sections: [Section], outline: [Heading], maximumCharacters: Int = 48_000) throws -> [Chunk] {
        guard maximumCharacters >= 256 else {
            throw KnowledgeSpineError.invalid("Knowledge map chunk bound is too small")
        }
        // Byte keys retain Python's exact Unicode identity; Swift String equality normalizes.
        var times: [Data: Any] = [:]
        for heading in outline { times[Data(heading.title.utf8)] = heading.startSeconds }
        var current: [Piece] = [], chunks: [Chunk] = []
        var currentSize = 0
        func flush() throws {
            guard !current.isEmpty else { return }
            chunks.append(try makeChunk(index: chunks.count + 1, pieces: current))
            current = []
            currentSize = 0
        }
        for (sectionOrder, section) in sections.enumerated() {
            let title = section.title.isEmpty ? "逐字稿正文" : section.title
            let paragraphs = section.paragraphs.filter { !KnowledgeTextContract.trim($0).isEmpty }
            for (paragraphIndex, paragraph) in paragraphs.enumerated() {
                for (pieceIndex, text) in split(paragraph, limit: maximumCharacters / 2).enumerated() {
                    let piece = Piece(title: title, sectionOrder: sectionOrder, paragraphIndex: paragraphIndex,
                        pieceIndex: pieceIndex, startSeconds: times[Data(title.utf8)] ?? NSNull(), text: text)
                    let size = try pieceSize(piece)
                    if !current.isEmpty && 16 + currentSize + size + 2 * current.count > maximumCharacters { try flush() }
                    current.append(piece)
                    currentSize += size
                }
            }
        }
        try flush()
        return chunks
    }

    /// Shared payload formatting only. Token planning never treats this char count as admission.
    static func makeChunk(index: Int, pieces: [Piece]) throws -> Chunk {
        guard index > 0, !pieces.isEmpty else { throw KnowledgeSpineError.invalid("Empty knowledge map chunk") }
        return try Chunk(index: index, pieces: pieces,
            text: pieces.map { "## " + $0.title + "\n" + $0.text }.joined(separator: "\n\n"),
            characterCount: 16 + pieces.reduce(0) { try $0 + pieceSize($1) } + 2 * (pieces.count - 1))
    }

    static func aggregate(_ chunks: [Chunk], outputs: [Any]) throws -> [[String: Any]] {
        guard chunks.count == outputs.count else {
            throw KnowledgeSpineError.invalid("Knowledge map chunk/output counts do not match")
        }
        return try zip(chunks, outputs).map { chunk, output in
            ["chunk_index": chunk.index, "chunk_count": chunks.count,
             "sections": chunk.pieces.map { $0.metadata },
             "map_output": try KnowledgeOutputShape.validate(output)]
        }
    }

    private static func split(_ text: String, limit: Int) -> [String] {
        let scalars = Array(text.unicodeScalars)
        if scalars.count <= limit { return [text] }
        let punctuation = Set("。！？!?.\n ".unicodeScalars)
        var start = 0, result: [String] = []
        while start < scalars.count {
            var end = min(scalars.count, start + limit)
            if end < scalars.count,
               let boundary = (start + 1..<end).reversed().first(where: { punctuation.contains(scalars[$0]) }),
               boundary > start + limit / 2 { end = boundary + 1 }
            result.append(String(String.UnicodeScalarView(scalars[start..<end])))
            start = end
        }
        return result
    }

    /// json.dumps(..., ensure_ascii=False) scalar count with Python's default separators.
    /// Only the fixed six-field piece shape is counted; never general-purpose JSON rewriting.
    private static func pieceSize(_ piece: Piece) throws -> Int {
        let keys = ["section_title", "section_order", "paragraph_index", "piece_index", "start_seconds", "text"]
        return 2 + 2 * (keys.count - 1) + 2 * keys.count + keys.reduce(0) { $0 + stringSize($1) }
            + stringSize(piece.title) + String(piece.sectionOrder).count + String(piece.paragraphIndex).count
            + String(piece.pieceIndex).count + (try timeSize(piece.startSeconds)) + stringSize(piece.text)
    }

    private static func stringSize(_ text: String) -> Int {
        2 + text.unicodeScalars.reduce(0) { count, scalar in
            switch scalar.value {
            case 8, 9, 10, 12, 13, 34, 92: return count + 2
            case 0..<32: return count + 6
            default: return count + 1
            }
        }
    }

    private static func timeSize(_ value: Any) throws -> Int {
        if value is NSNull { return 4 }
        guard let number = value as? NSNumber else {
            throw KnowledgeSpineError.invalid("Knowledge map timestamp must be numeric or null")
        }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? 4 : 5 }
        if ["f", "d"].contains(String(cString: number.objCType)) {
            let value = number.doubleValue
            if value.isNaN { return 3 }
            if value.isInfinite { return value < 0 ? 9 : 8 }
            return String(value).count
        }
        return number.stringValue.count
    }
}
