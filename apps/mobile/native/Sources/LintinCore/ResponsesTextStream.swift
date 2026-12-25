import Foundation

enum ResponsesTextError: Error, Equatable {
    case invalidResponse, incomplete, refused, failed, unsupportedCapability
}

struct ResponsesTextResult: Equatable, Sendable {
    struct Usage: Codable, Equatable, Sendable {
        let input_tokens: Int
        let output_tokens: Int
        let total_tokens: Int
    }
    let responseID: String
    let text: String
    let usage: Usage?
}

/// Responses text events, not the Web server's sources/delta/done protocol.
/// Contract: openai/openai-python types/responses/{response_text_delta_event,
/// response_completed_event,response_failed_event,response_incomplete_event}.py (2026-09-27).
actor ResponsesTextStream {
    private struct Frame: Decodable {
        let type: String
        let delta: String?
        let item_id: String?
        let response: Response?
        let item: Item?
    }
    private struct Response: Decodable {
        let id: String
        let object: String
        let status: String
        let output: [Item]?
        let usage: ResponsesTextResult.Usage?
    }
    private struct Item: Decodable {
        struct Part: Decodable { let type: String; let text: String? }
        let type: String
        let id: String
        let role: String?
        let status: String?
        let phase: String?
        let content: [Part]?
    }
    private let maximumTextBytes: Int
    private var text = ""
    private var textBytes = 0
    private var responseID: String?
    private var itemID: String?
    private var completed: ResponsesTextResult?

    init(maximumTextBytes: Int) { self.maximumTextBytes = maximumTextBytes }

    func consume(_ data: Data, onDelta: @Sendable (String) async throws -> Void) async throws -> Bool {
        try Task.checkCancellation()
        guard completed == nil, let frame = try? JSONDecoder().decode(Frame.self, from: data) else {
            throw ResponsesTextError.invalidResponse
        }
        switch frame.type {
        case "error", "response.failed": throw ResponsesTextError.failed
        case "response.incomplete": throw ResponsesTextError.incomplete
        case "response.refusal.delta", "response.refusal.done": throw ResponsesTextError.refused
        case "response.created", "response.in_progress", "response.completed":
            guard let response = frame.response, response.object == "response", !response.id.isEmpty,
                  responseID == nil || responseID == response.id else { throw ResponsesTextError.invalidResponse }
            responseID = response.id
            if frame.type == "response.completed" {
                let root = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                let body = root?["response"] as? [String: Any]
                guard (body?["error"] == nil || body?["error"] is NSNull),
                      (body?["incomplete_details"] == nil || body?["incomplete_details"] is NSNull) else {
                    throw ResponsesTextError.invalidResponse
                }
                completed = try finish(response)
                return false
            }
        case "response.output_item.added":
            guard let item = frame.item, ["reasoning", "message"].contains(item.type),
                  item.type != "message" || item.role == "assistant" else { throw ResponsesTextError.invalidResponse }
        case "response.output_text.delta":
            guard let delta = frame.delta, let id = frame.item_id, !id.isEmpty,
                  itemID == nil || itemID == id else { throw ResponsesTextError.invalidResponse }
            guard delta.utf8.count <= maximumTextBytes - textBytes else { throw ProviderTransportError.responseTooLarge }
            itemID = id; text += delta; textBytes += delta.utf8.count
            if !delta.isEmpty { try await onDelta(delta) }
        default: break // Lifecycle/annotation/reasoning events are never answer text.
        }
        return true
    }

    func result() throws -> ResponsesTextResult {
        guard let completed else { throw ResponsesTextError.incomplete }
        return completed
    }

    private func finish(_ response: Response) throws -> ResponsesTextResult {
        guard response.status == "completed", let items = response.output else { throw ResponsesTextError.incomplete }
        let messages = items.filter { $0.type != "reasoning" }
        guard messages.count == 1, let message = messages.first,
              message.type == "message", message.role == "assistant", message.status == "completed",
              message.phase == nil || message.phase == "final_answer",
              message.id == itemID, let content = message.content else { throw ResponsesTextError.invalidResponse }
        if content.contains(where: { $0.type == "refusal" }) { throw ResponsesTextError.refused }
        guard content.allSatisfy({ $0.type == "output_text" && $0.text != nil }),
              content.compactMap(\.text).joined() == text,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ResponsesTextError.invalidResponse }
        if let usage = response.usage {
            guard usage.input_tokens >= 0, usage.output_tokens >= 0,
                  usage.total_tokens >= usage.input_tokens,
                  usage.total_tokens - usage.input_tokens == usage.output_tokens else { throw ResponsesTextError.invalidResponse }
        }
        return .init(responseID: response.id, text: text, usage: response.usage)
    }
}
