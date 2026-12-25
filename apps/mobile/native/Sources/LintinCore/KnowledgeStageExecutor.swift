import Foundation

/// Narrow Native dependency. Count the exact request plus model-specific framing;
/// estimates are explicitly rejected. Counting may send text externally, so authorization
/// precedes measurement too. ResponsesKnowledgePort implements explicit-capability counting.
protocol KnowledgeStagePort {
    func measure(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement
    func generate(_ request: KnowledgeStageRequest) async throws -> Data
}

/// One production-prompt step; one bounded retry for received transient HTTP errors.
/// Timeouts and unknown submissions are never retried. No cache trust, DB or publication.
/// The job owner must supply a live check bound to attempt/generation/source and provider
/// revision. Authority is mandatory, never an optional default no-op.
struct KnowledgeStageExecutor {
    let port: any KnowledgeStagePort
    let maximumResponseBytes: Int
    let requireCurrentAuthority: (KnowledgeStageRequest) async throws -> Void
    var transientRetryDelayNanoseconds: UInt64 = 1_000_000_000
    var beforeRequest: () async throws -> Void = {}

    /// Production construction requires the existing application writer; never opens a
    /// second production writer and never reads Keychain merely to check authority.
    static func authorized(port: any KnowledgeStagePort, maximumResponseBytes: Int,
                           writer: NativeDatabaseWriter, attempt: AIBundleAttempt, profile: ProviderProfile) throws -> Self {
        let authority = try KnowledgeStageAuthority(writer: writer, attempt: attempt, profile: profile)
        return Self(port: port, maximumResponseBytes: maximumResponseBytes, requireCurrentAuthority: {
            try await authority.require($0)
        })
    }

    /// Production Responses construction derives capabilities only from the confirmed DB binding.
    /// Registration itself is local-only; this factory does not discover capabilities or send text.
    static func responses(writer: NativeDatabaseWriter, settings: ProviderSettingsService,
                          attempt: AIBundleAttempt, maximumResponseBytes: Int,
                          transport: (any ProviderHTTPTransport)? = nil) async throws -> Self {
        try Task.checkCancellation()
        guard await settings.usesWriter(writer) else { throw KnowledgeStageError.invalidRequest }
        let authority = try KnowledgeStageAuthority(writer: writer, attempt: attempt)
        let record = try await authority.responseCapability()
        let port = try KnowledgePorts.make(capability: record.capability, settings: settings,
                                           transport: transport, maximumResponseBytes: maximumResponseBytes)
        try Task.checkCancellation()
        return Self(port: port, maximumResponseBytes: maximumResponseBytes, requireCurrentAuthority: {
            try await authority.require($0)
        })
    }

    /// Planning counts are external work too. Recheck authority before and after every count.
    /// A returned receipt is not permission to generate later without a fresh run admission.
    func admit(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement {
        guard maximumResponseBytes > 0 else { throw KnowledgeStageError.invalidRequest }
        try await beforeRequest()
        try await checkAuthority(request)
        let measurement: KnowledgeTokenMeasurement
        do { measurement = try await port.measure(request) }
        catch is CancellationError { throw CancellationError() }
        catch {
            try Task.checkCancellation()
            ProcessingTrace.record(.stepFailed, ProcessingTrace.failure(error))
            // Never propagate provider errors, reflected credentials, URLs or source text.
            throw KnowledgeStageError.measurementFailed
        }
        try Task.checkCancellation()
        try KnowledgeContextBudget.validate(measurement, for: request)
        try await checkAuthority(request)
        return measurement
    }

    func run<Output>(_ request: KnowledgeStageRequest,
                     validate: (Any) throws -> Output) async throws -> Output {
        try await runWithData(request, validate: validate).output
    }

    /// Preserve exact validated response bytes for a durable checkpoint; never reserialize
    /// model output or let storage-only shape checks replace the supplied domain validator.
    func runWithData<Output>(_ request: KnowledgeStageRequest,
                             measurement: KnowledgeTokenMeasurement? = nil,
                             beforeGeneration: () async throws -> Void = {},
                             validate: (Any) throws -> Output) async throws -> (data: Data, output: Output) {
        if let measurement {
            try await checkAuthority(request)
            try KnowledgeContextBudget.validate(measurement, for: request)
        } else { _ = try await admit(request) }
        let data = try await generateWithRecovery(request, beforeGeneration: beforeGeneration)
        try await checkAuthority(request)
        guard !data.isEmpty, data.count <= maximumResponseBytes else { throw KnowledgeStageError.responseTooLarge }
        let output: Output
        var parsedJSON = false
        do {
            let object = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
            parsedJSON = true
            output = try validate(object)
        } catch is CancellationError { throw CancellationError() }
        catch {
            let validation: ProcessingDiagnosticJournal.Detail.Validation
            let localMessage: String?
            if case KnowledgeSpineError.invalid(let message) = error { localMessage = message }
            else if case KnowledgeChapterError.invalid(let message) = error { localMessage = message }
            else { localMessage = nil }
            switch localMessage.map(KnowledgeValidationFailure.code) {
            case "INVALID_SOURCE_SUPPORT": validation = .sourceSupport
            case "INVALID_HIGHLIGHT": validation = .highlight
            case "INVALID_CHAPTER_STRUCTURE": validation = .chapterStructure
            case "INVALID_SUMMARY": validation = .summary
            default: validation = parsedJSON ? .schema : .jsonSyntax
            }
            ProcessingTrace.record(.validationFailed, .init(failure: .invalidOutput, responseBytes: data.count, validation: validation))
            #if DEBUG && targetEnvironment(simulator)
            if ProcessInfo.processInfo.environment["LINTIN_QA_CAPTURE_FAILURES"] == "1" {
                let file = FileManager.default.temporaryDirectory.appendingPathComponent("qa-invalid-output.json")
                try? data.write(to: file, options: .atomic)
                try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            }
            #endif
            throw KnowledgeStageError.invalidOutput
        }
        try Task.checkCancellation()
        return (data, output)
    }

    private func generateWithRecovery(_ request: KnowledgeStageRequest, beforeGeneration: () async throws -> Void) async throws -> Data {
        for attempt in 0...1 {
            // Lifecycle/storage admission failures must not be classified as wire errors.
            try await beforeRequest()
            try await beforeGeneration()
            do { return try await port.generate(request) }
            catch is CancellationError { throw CancellationError() }
            catch is ModelJSONObject.Failure {
                ProcessingTrace.record(.validationFailed, .init(failure: .invalidOutput, validation: .jsonSyntax))
                throw KnowledgeStageError.invalidOutput
            }
            catch let rejection as OpenAIErrorEnvelope {
                guard attempt == 0, rejection == .server else { throw KnowledgeStageError.providerRejected(rejection) }
                ProcessingTrace.record(.providerRetry, .init(retry: attempt + 1, providerError: rejection))
                try await Task.sleep(nanoseconds: transientRetryDelayNanoseconds)
                try await checkAuthority(request)
            }
            catch ProviderTransportError.http(let status) {
                guard attempt == 0, [500, 502, 503, 504].contains(status) else {
                    throw KnowledgeStageError.httpStatus(status)
                }
                ProcessingTrace.record(.providerRetry, .init(failure: .http, httpStatus: status, retry: attempt + 1))
                // Retry the identical request, not an editorial correction with
                // a provider error body appended. Cancellation/revocation wins.
                try await Task.sleep(nanoseconds: transientRetryDelayNanoseconds)
                try await checkAuthority(request)
            }
            catch OpenAICompatibleError.incomplete { throw KnowledgeStageError.incompleteResponse }
            catch OpenAICompatibleError.emptyContent { throw KnowledgeStageError.emptyResponse }
            catch ResponsesKnowledgeError.incomplete { throw KnowledgeStageError.incompleteResponse }
            catch ResponsesKnowledgeError.refused { throw KnowledgeStageError.providerRejected(.request) }
            catch ResponsesKnowledgeError.invalidResponse { throw KnowledgeStageError.invalidOutput }
            catch ProviderTransportError.timedOut {
                let local = URL(string: request.provider.baseURL)?.host.map(ProviderConfiguration.isLocalHTTPHost) ?? false
                throw local ? KnowledgeStageError.localEndpointTimedOut : KnowledgeStageError.requestTimedOut
            }
            catch ProviderTransportError.connectionLost { throw KnowledgeStageError.connectionLost }
            catch {
                try Task.checkCancellation()
                throw KnowledgeStageError.generationFailed
            }
        }
        throw KnowledgeStageError.generationFailed
    }

    func checkAuthority(_ request: KnowledgeStageRequest) async throws {
        try Task.checkCancellation()
        do { try await requireCurrentAuthority(request) }
        catch is CancellationError { throw CancellationError() }
        catch {
            try Task.checkCancellation()
            throw KnowledgeStageError.authorityRejected
        }
        try Task.checkCancellation()
    }
}

/// LibraryDatabase facades are actor-confined; only the existing writer is shared.
private actor KnowledgeStageAuthority {
    private let database: LibraryDatabase
    private let attempt: AIBundleAttempt
    private let profile: ProviderProfile
    private let capability: StoredResponsesCapability?

    init(writer: NativeDatabaseWriter, attempt: AIBundleAttempt, profile: ProviderProfile) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
        self.attempt = attempt
        self.profile = profile
        capability = nil
    }

    init(writer: NativeDatabaseWriter, attempt: AIBundleAttempt) throws {
        let database = try LibraryDatabase(url: writer.url, writer: writer)
        let record = try database.requireResponsesAIBundle(attempt)
        self.database = database
        self.attempt = attempt
        self.capability = record
        profile = .init(configuration: record.capability.limits.provider,
                        revision: record.capability.limits.providerRevision, hasCredential: true)
    }

    func responseCapability() throws -> StoredResponsesCapability {
        guard let capability, try database.requireResponsesAIBundle(attempt) == capability else {
            throw KnowledgeCapabilityError.unavailable
        }
        return capability
    }

    func require(_ request: KnowledgeStageRequest) throws {
        guard profile.hasCredential, request.provider == profile.configuration,
              request.providerRevision == profile.revision else { throw AIContentError.staleAttempt }
        try database.requireAIBundleStage(attempt: attempt, provider: request.provider,
                                          providerRevision: request.providerRevision)
        if capability != nil { _ = try responseCapability() }
    }
}
