import Foundation

/// Captures wire timing and numeric failures, never addresses, request headers,
/// payloads or server error text. Only an explicitly correlated processing task
/// produces a trace; opening a settings page does not create fake task records.
struct ProviderRequestDiagnostics {
    private let context = ProcessingTrace.context
    private let journal = ProcessingTrace.journal
    private let started = ProcessInfo.processInfo.systemUptime
    private var detail: ProcessingDiagnosticJournal.Detail

    init(_ request: URLRequest) {
        let path = request.url?.path ?? ""
        let endpoint: ProcessingDiagnosticJournal.Detail.Endpoint
        if path.hasSuffix("/chat/completions") { endpoint = .chatCompletions }
        else if path.hasSuffix("/input_tokens") { endpoint = .inputTokens }
        else if path.hasSuffix("/responses") { endpoint = .responses }
        else if path.hasSuffix("/speech-to-text") { endpoint = .speechToText }
        else if path.hasSuffix("/upload") { endpoint = .audioUpload }
        else if path.hasSuffix("/transcript") { endpoint = .transcriptionSubmit }
        else if path.contains("/transcript/") { endpoint = .transcriptionPoll }
        else { endpoint = .other }
        detail = .init(requestBytes: request.httpBody?.count ?? request.value(forHTTPHeaderField: "Content-Length").flatMap(Int.init),
            timeoutSeconds: request.timeoutInterval, requestID: UUID(), endpoint: endpoint,
            method: .init(rawValue: request.httpMethod ?? "GET") ?? .other,
            localEndpoint: request.url?.host.map(ProviderConfiguration.isLocalHTTPHost))
        emit(.httpStarted, detail)
    }
    func headers(_ response: HTTPURLResponse) {
        var value = detail; value.httpStatus = response.statusCode
        value.elapsedMS = elapsed; emit(.httpHeaders, value)
    }
    func completed(bytes: Int, status: Int) {
        var value = detail; value.responseBytes = bytes; value.httpStatus = status
        value.elapsedMS = elapsed; emit(.httpCompleted, value)
    }
    func failed(_ error: Error) {
        var value = ProcessingTrace.failure(error, since: started)
        value.requestID = detail.requestID; value.endpoint = detail.endpoint
        value.timeoutSeconds = detail.timeoutSeconds; value.method = detail.method
        emit(.httpFailed, value)
    }
    private var elapsed: Double { max(0, (ProcessInfo.processInfo.systemUptime - started) * 1000) }
    private func emit(_ event: ProcessingDiagnosticJournal.Event, _ value: ProcessingDiagnosticJournal.Detail) {
        guard let context else { return }
        journal.record(event, context: context, detail: value)
    }
}
