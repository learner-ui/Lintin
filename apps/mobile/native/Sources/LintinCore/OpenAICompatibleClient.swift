import Foundation

enum OpenAICompatibleError: Error, Equatable { case emptyContent, invalidResponse, incomplete, streamFailed }

/// Desktop `ai_provider.OpenAICompatibleClient` on the device, over the bounded no-redirect transport.
/// Automatic generation prefers Chat for Gemini (the verified Web path), Responses otherwise;
/// protocol fallback is limited to HTTP 400/404/405/422. Streaming retains Responses-first. The same one-shot
/// compatibility fallbacks (drop `text.format`/`reasoning`, `response_format`/`reasoning_effort`/`stream_options`
/// after 400/422), one empty-content retry for Chat, and the same stream completion rules. The key is read from the
/// Keychain by the caller immediately before use and never leaves Native.
struct OpenAICompatibleClient {
    struct Result: Equatable, Sendable {
        let text: String
        let mode: String
        let responseID: String?
        let usage: ResponsesTextResult.Usage?
    }

    let configuration: ProviderConfiguration
    let apiKey: String
    let transport: any ProviderHTTPTransport
    var maximumRequestBytes = 8 * 1024 * 1024
    var requestTimeout: TimeInterval = 120
    var emptyContentDelayNanoseconds: UInt64 = 500_000_000

    private static let fallbackStatuses: Set<Int> = [400, 404, 405, 422]
    private static let compatibilityStatuses: Set<Int> = [400, 422]

    func listModels() async throws -> [String] {
        let response = try await transport.send(try request("models", method: "GET", body: nil, stream: false))
        guard (200..<300).contains(response.status) else { throw ProviderTransportError.http(response.status) }
        guard let root = try? JSONSerialization.jsonObject(with: response.data) as? [String: Any] else { return [] }
        let items = root["data"] as? [Any] ?? []
        let ids = items.compactMap { ($0 as? [String: Any])?["id"] }.compactMap { value -> String? in
            if let text = value as? String { return text.isEmpty ? nil : text }
            if let number = value as? NSNumber { return number.stringValue }
            return nil
        }
        return Array(Set(ids)).sorted()
    }

    func generate(system: String, user: String, json: Bool) async throws -> Result {
        switch configuration.apiMode {
        case .responses: return try await responses(system, user, json: json)
        case .chatCompletions: return try await chat(system, user, json: json)
        case .auto:
            // The project's verified Gemini Web service uses Chat Completions.
            // Automatic mode follows that route first; explicit modes remain explicit.
            if configuration.model.lowercased().contains("gemini") {
                do { return try await chat(system, user, json: json) }
                catch ProviderTransportError.http(let status) where Self.fallbackStatuses.contains(status) {
                    return try await responses(system, user, json: json)
                }
            }
            do { return try await responses(system, user, json: json) }
            catch ProviderTransportError.http(let status) where Self.fallbackStatuses.contains(status) {
                return try await chat(system, user, json: json)
            }
        }
    }

    func stream(system: String, user: String, onDelta: @Sendable (String) async throws -> Void) async throws -> Result {
        if configuration.apiMode != .chatCompletions {
            do { return try await responsesStream(system, user, onDelta: onDelta) }
            catch ProviderTransportError.http(let status) where configuration.apiMode == .auto && Self.fallbackStatuses.contains(status) {}
        }
        var payload = chatPayload(system, user, json: false)
        payload["stream"] = true
        payload["stream_options"] = ["include_usage": true]
        return try await chatStream(payload, onDelta: onDelta)
    }

    /// JSON generation keeps the configured protocol and JSON request contract.
    /// Streaming exposes real receipt progress; only a terminal response is returned.
    func generateStream(system: String, user: String, onDelta: @Sendable (String) async throws -> Void) async throws -> Result {
        func chatJSON() async throws -> Result {
            var payload = chatPayload(system, user, json: true)
            payload["stream"] = true; payload["stream_options"] = ["include_usage": true]
            return try await chatStream(payload, onDelta: onDelta)
        }
        switch configuration.apiMode {
        case .chatCompletions: return try await chatJSON()
        case .responses: return try await responsesStream(system, user, json: true, onDelta: onDelta)
        case .auto:
            if configuration.model.lowercased().contains("gemini") {
                do { return try await chatJSON() }
                catch ProviderTransportError.http(let status) where Self.fallbackStatuses.contains(status) {
                    return try await responsesStream(system, user, json: true, onDelta: onDelta)
                }
            }
            do { return try await responsesStream(system, user, json: true, onDelta: onDelta) }
            catch ProviderTransportError.http(let status) where Self.fallbackStatuses.contains(status) { return try await chatJSON() }
        }
    }

    // MARK: Responses

    private func reasoning() -> [String: Any] {
        configuration.reasoningEffort == "default" ? [:] : ["reasoning": ["effort": configuration.reasoningEffort]]
    }

    private func responses(_ system: String, _ user: String, json: Bool) async throws -> Result {
        var payload: [String: Any] = ["model": configuration.model, "instructions": system, "input": user, "store": false]
        payload.merge(reasoning()) { $1 }
        if json { payload["text"] = ["format": ["type": "json_object"]] }
        var response = try await transport.send(try request("responses", body: payload, stream: false))
        if Self.compatibilityStatuses.contains(response.status), payload["text"] != nil || payload["reasoning"] != nil {
            payload["text"] = nil; payload["reasoning"] = nil
            response = try await transport.send(try request("responses", body: payload, stream: false))
        }
        guard (200..<300).contains(response.status) else { throw ProviderTransportError.http(response.status) }
        guard let data = try? JSONSerialization.jsonObject(with: response.data) as? [String: Any] else {
            throw OpenAICompatibleError.invalidResponse
        }
        try OpenAIErrorEnvelope.reject(data)
        if data["status"] as? String == "incomplete" { throw OpenAICompatibleError.incomplete }
        var text = (data["output_text"] as? String) ?? ""
        if text.isEmpty {
            for item in data["output"] as? [[String: Any]] ?? [] where item["type"] as? String == "message" {
                for part in item["content"] as? [[String: Any]] ?? [] where ["output_text", "text"].contains(part["type"] as? String ?? "") {
                    text += part["text"] as? String ?? ""
                }
            }
        }
        guard !text.isEmpty else { throw OpenAICompatibleError.emptyContent }
        return Result(text: text, mode: "responses", responseID: data["id"] as? String, usage: Self.usage(data["usage"]))
    }

    private func responsesStream(_ system: String, _ user: String, json: Bool = false, onDelta: @Sendable (String) async throws -> Void) async throws -> Result {
        var payload: [String: Any] = ["model": configuration.model, "instructions": system, "input": user, "store": false, "stream": true]
        payload.merge(reasoning()) { $1 }
        if json { payload["text"] = ["format": ["type": "json_object"]] }
        let state = StreamState()
        for attempt in 0...1 {
            do {
                try await streaming().stream(try request("responses", body: payload, stream: true)) { event in
                    let encoded = String(decoding: event, as: UTF8.self).trimmingCharacters(in: .whitespaces)
                    if encoded == "[DONE]" { return false }
                    guard let data = try JSONSerialization.jsonObject(with: event) as? [String: Any] else { return true }
                    let type = data["type"] as? String
                    if type == "response.incomplete" { throw OpenAICompatibleError.incomplete }
                    if ["error", "response.failed"].contains(type ?? "") { throw OpenAICompatibleError.streamFailed }
                    if type == "response.output_text.delta", let delta = data["delta"] as? String, !delta.isEmpty {
                        await state.append(delta)
                        try await onDelta(delta)
                    }
                    let item = data["response"] as? [String: Any] ?? [:]
                    await state.identify(item["id"] as? String)
                    if type == "response.completed" {
                        await state.complete(usage: Self.usage(item["usage"]))
                        return false
                    }
                    return true
                }
                break
            } catch ProviderTransportError.http(let status) where attempt == 0
                && Self.compatibilityStatuses.contains(status)
                && (payload["text"] != nil || payload["reasoning"] != nil) {
                payload["text"] = nil; payload["reasoning"] = nil
            }
        }
        let result = await state.snapshot()
        guard result.completed else { throw OpenAICompatibleError.streamFailed }
        guard !result.text.isEmpty else { throw OpenAICompatibleError.emptyContent }
        return Result(text: result.text, mode: "responses_stream", responseID: result.id, usage: result.usage)
    }

    // MARK: Chat Completions

    private func chatPayload(_ system: String, _ user: String, json: Bool) -> [String: Any] {
        var payload: [String: Any] = ["model": configuration.model,
            "messages": [["role": "system", "content": system], ["role": "user", "content": user]]]
        if configuration.reasoningEffort != "default" { payload["reasoning_effort"] = configuration.reasoningEffort }
        if json { payload["response_format"] = ["type": "json_object"] }
        return payload
    }

    private func chat(_ system: String, _ user: String, json: Bool) async throws -> Result {
        var payload = chatPayload(system, user, json: json)
        for attempt in 0...1 {
            var response = try await transport.send(try request("chat/completions", body: payload, stream: false))
            if Self.compatibilityStatuses.contains(response.status), payload["response_format"] != nil || payload["reasoning_effort"] != nil {
                payload["response_format"] = nil; payload["reasoning_effort"] = nil
                response = try await transport.send(try request("chat/completions", body: payload, stream: false))
            }
            guard (200..<300).contains(response.status) else { throw ProviderTransportError.http(response.status) }
            guard let data = try? JSONSerialization.jsonObject(with: response.data) as? [String: Any] else {
                throw OpenAICompatibleError.invalidResponse
            }
            try OpenAIErrorEnvelope.reject(data)
            let finish = (data["choices"] as? [[String: Any]])?.first?["finish_reason"] as? String
            if finish == "length" || finish == "content_filter" { throw OpenAICompatibleError.incomplete }
            let message = ((data["choices"] as? [[String: Any]])?.first?["message"]) as? [String: Any] ?? [:]
            if let content = Self.content(message["content"]), !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return Result(text: content, mode: "chat_completions", responseID: data["id"] as? String, usage: Self.usage(data["usage"]))
            }
            if attempt == 1 { break }
            try await Task.sleep(nanoseconds: emptyContentDelayNanoseconds)
        }
        throw OpenAICompatibleError.emptyContent
    }

    private func chatStream(_ initial: [String: Any], onDelta: @Sendable (String) async throws -> Void) async throws -> Result {
        var payload = initial
        for attempt in 0...1 {
            do { return try await chatStreamOnce(payload, onDelta: onDelta) }
            catch ProviderTransportError.http(let status) where Self.compatibilityStatuses.contains(status)
                && (payload["response_format"] != nil || payload["reasoning_effort"] != nil || payload["stream_options"] != nil) {
                payload["response_format"] = nil; payload["reasoning_effort"] = nil; payload["stream_options"] = nil
                // As on desktop, the compatibility retry's own failures (including empty content) are final.
                return try await chatStreamOnce(payload, onDelta: onDelta)
            } catch OpenAICompatibleError.emptyContent where attempt == 0 {
                try await Task.sleep(nanoseconds: emptyContentDelayNanoseconds)
            }
        }
        throw OpenAICompatibleError.emptyContent
    }

    private func chatStreamOnce(_ payload: [String: Any], onDelta: @Sendable (String) async throws -> Void) async throws -> Result {
        let state = StreamState()
        try await streaming().stream(try request("chat/completions", body: payload, stream: true)) { event in
            let text = String(decoding: event, as: UTF8.self).trimmingCharacters(in: .whitespaces)
            if text == "[DONE]" { await state.complete(usage: nil); return false }
            guard let data = (try? JSONSerialization.jsonObject(with: event)) as? [String: Any] else { return true }
            if let error = data["error"], !(error is NSNull) { throw OpenAICompatibleError.streamFailed }
            await state.identify(data["id"] as? String)
            if let usage = Self.usage(data["usage"]) { await state.setUsage(usage) }
            guard let choice = (data["choices"] as? [Any])?.first as? [String: Any] else { return true }
            let finish = choice["finish_reason"] as? String
            if finish == "length" || finish == "content_filter" { throw OpenAICompatibleError.incomplete }
            if finish == "stop" { await state.complete(usage: nil) }
            let message = (choice["delta"] as? [String: Any]) ?? (choice["message"] as? [String: Any]) ?? [:]
            if let content = Self.content(message["content"]), !content.isEmpty {
                await state.append(content)
                try await onDelta(content)
            }
            return true
        }
        let result = await state.snapshot()
        guard result.completed else { throw OpenAICompatibleError.streamFailed }
        guard !result.text.isEmpty else { throw OpenAICompatibleError.emptyContent }
        return Result(text: result.text, mode: "chat_completions_stream", responseID: result.id, usage: result.usage)
    }

    // MARK: Wire

    private func streaming() throws -> any ProviderHTTPStreamingTransport {
        guard let transport = transport as? any ProviderHTTPStreamingTransport else { throw OpenAICompatibleError.streamFailed }
        return transport
    }

    private func request(_ path: String, method: String = "POST", body: [String: Any]?, stream: Bool) throws -> URLRequest {
        guard let base = URL(string: configuration.baseURL) else { throw ProviderSettingsError.invalidConfiguration }
        var wire = URLRequest(url: base.appendingPathComponent(path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: requestTimeout)
        wire.httpMethod = method
        if let body {
            let data = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys, .withoutEscapingSlashes])
            guard data.count <= maximumRequestBytes else { throw KnowledgeStageError.requestTooLarge }
            wire.httpBody = data
            wire.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        wire.setValue(stream ? "text/event-stream" : "application/json", forHTTPHeaderField: "Accept")
        wire.setValue("Bearer " + apiKey, forHTTPHeaderField: "Authorization")
        return wire
    }

    private static func content(_ value: Any?) -> String? {
        if let text = value as? String { return text }
        if let parts = value as? [Any] {
            return parts.compactMap { ($0 as? [String: Any])?["text"] as? String }.joined()
        }
        return nil
    }

    /// Responses `input/output_tokens` or Chat `prompt/completion_tokens`; absent or malformed usage is nil.
    private static func usage(_ value: Any?) -> ResponsesTextResult.Usage? {
        guard let usage = value as? [String: Any] else { return nil }
        let input = (usage["input_tokens"] ?? usage["prompt_tokens"]) as? Int
        let output = (usage["output_tokens"] ?? usage["completion_tokens"]) as? Int
        guard let input, let output else { return nil }
        return .init(input_tokens: input, output_tokens: output, total_tokens: usage["total_tokens"] as? Int ?? input + output)
    }

    private actor StreamState {
        private var text = "", id: String?, usage: ResponsesTextResult.Usage?, completed = false
        func append(_ delta: String) { text += delta }
        func identify(_ value: String?) { if id == nil { id = value } }
        func setUsage(_ value: ResponsesTextResult.Usage) { usage = value }
        func complete(usage value: ResponsesTextResult.Usage?) { completed = true; if let value { usage = value } }
        func snapshot() -> (text: String, id: String?, usage: ResponsesTextResult.Usage?, completed: Bool) { (text, id, usage, completed) }
    }
}

/// Desktop `extract_json_object`: the first complete object in a fenced block, then in the whole reply, scanning
/// balanced spans only — never repairing a dangling brace, trailing comma or malformed string. A top-level array is
/// rejected. Scans Unicode scalars, as Python indexes code points.
enum ModelJSONObject {
    enum Failure: Error, Equatable { case empty, array, missing }

    static func extract(_ value: String) throws -> Data {
        var text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.unicodeScalars.first == "\u{FEFF}" { text.unicodeScalars.removeFirst() }
        guard !text.isEmpty else { throw Failure.empty }
        var candidates: [String] = []
        if let fence = try? NSRegularExpression(pattern: "```(?:json)?\\s*(.*?)```", options: [.caseInsensitive, .dotMatchesLineSeparators]) {
            let range = NSRange(text.startIndex..., in: text)
            for match in fence.matches(in: text, range: range) {
                if let group = Range(match.range(at: 1), in: text) {
                    candidates.append(String(text[group]).trimmingCharacters(in: .whitespacesAndNewlines))
                }
            }
        }
        candidates.append(text)
        for candidate in candidates {
            if candidate.hasPrefix("["), (try? JSONSerialization.jsonObject(with: Data(candidate.utf8))) != nil { throw Failure.array }
            let scalars = Array(candidate.unicodeScalars)
            for (start, end) in spans(scalars) {
                var fragment = String.UnicodeScalarView(); fragment.append(contentsOf: scalars[start..<end])
                let data = Data(String(fragment).utf8)
                if (try? JSONSerialization.jsonObject(with: data)) is [String: Any] { return data }
            }
        }
        throw Failure.missing
    }

    private static func spans(_ value: [Unicode.Scalar]) -> [(Int, Int)] {
        var spans: [(Int, Int)] = [], start: Int?, depth = 0, inString = false, escaped = false
        for (index, char) in value.enumerated() {
            guard let open = start else {
                if char == "{" { start = index; depth = 1 }
                continue
            }
            if inString {
                if escaped { escaped = false } else if char == "\\" { escaped = true } else if char == "\"" { inString = false }
                continue
            }
            if char == "\"" { inString = true }
            else if char == "{" { depth += 1 }
            else if char == "}" {
                depth -= 1
                if depth == 0 { spans.append((open, index + 1)); start = nil }
                else if depth < 0 { start = nil; depth = 0 }
            }
        }
        return spans
    }
}
