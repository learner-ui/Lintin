import Foundation

/// SSE framing only; Responses event semantics belong to the text adapter.
/// UTF-8 is decoded only at line boundaries, not at arbitrary network chunk boundaries.
/// https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
struct ProviderSSEDecoder {
    let maximumBytes: Int
    private var received = 0
    private var line = Data()
    private var fields: [String] = []
    private var skipLF = false
    private var firstLine = true

    // Declared explicitly: the synthesized memberwise initializer is private
    // because the stored state above is private, which older toolchains reject
    // when another file in the module creates the decoder.
    init(maximumBytes: Int) {
        self.maximumBytes = maximumBytes
    }

    mutating func append(_ byte: UInt8) throws -> Data? {
        guard received < maximumBytes else { throw ProviderTransportError.responseTooLarge }
        received += 1
        if skipLF { skipLF = false; if byte == 10 { return nil } }
        guard byte == 10 || byte == 13 else { line.append(byte); return nil }
        skipLF = byte == 13
        guard var text = String(data: line, encoding: .utf8) else { throw ProviderTransportError.invalidResponse }
        line.removeAll(keepingCapacity: true)
        if firstLine { firstLine = false; if text.first == "\u{FEFF}" { text.removeFirst() } }
        if text.isEmpty {
            guard !fields.isEmpty else { return nil }
            let event = Data(fields.joined(separator: "\n").utf8)
            fields.removeAll(keepingCapacity: true)
            return event
        }
        let colon = text.firstIndex(of: ":") ?? text.endIndex
        guard text[..<colon] == "data" else { return nil }
        var value = colon == text.endIndex ? "" : String(text[text.index(after: colon)...])
        if value.first == " " { value.removeFirst() }
        fields.append(value)
        return nil
    }
    // EOF is not a dispatch: an unfinished frame is discarded; the Responses adapter
    // must require response.completed rather than treating a disconnected stream as success.
}
