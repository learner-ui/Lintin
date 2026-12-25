import CryptoKit
import Foundation

public enum ClipSummaryError: Error, Equatable {
    case confirmationRequired, invalidRequest, noTranscript, tooLarge, running, attemptEnded, modelUnavailable
}

public struct ClipSummaryOutput: Codable, Equatable, Sendable {
    public let title: String
    public let points: [String]
}

/// Desktop `ClipSummaryService.state`: NOT_STARTED, RUNNING, SUCCEEDED, FAILED or STALE.
public struct ClipSummaryState: Codable, Equatable, Sendable {
    public let status: String
    public let summary: ClipSummaryOutput?
    public let run_id: String?
    public let error: String?
    static let notStarted = ClipSummaryState(status: "NOT_STARTED", summary: nil, run_id: nil, error: nil)
}

/// Desktop `clip_summary_contracts`: bounded evidence identity and validated output.
enum ClipSummaryContract {
    static func source(_ detail: ClipDetail) -> (source: String, fingerprint: String) {
        let sentences = detail.sentences.map { sentence in
            PromptInputJSON.object([("id", .integer(sentence.id)), ("start_seconds", .number(sentence.start_seconds)),
                                    ("end_seconds", .number(sentence.end_seconds)),
                                    ("speaker", sentence.speaker.map(PromptInputJSON.string) ?? .null), ("text", .string(sentence.text))])
        }
        let source = PromptInputJSON.object([("start_seconds", .number(detail.clip.start_seconds)),
                                             ("end_seconds", .number(detail.clip.end_seconds)),
                                             ("sentences", .array(sentences))]).encoded(sortKeys: true)
        return (source, SHA256.hash(data: Data(source.utf8)).map { String(format: "%02x", $0) }.joined())
    }

    /// Title 1–120 and one to six points of 1–800 characters, all measured after Python-style strip.
    static func validate(_ value: Any) throws -> ClipSummaryOutput {
        guard let object = value as? [String: Any], let rawTitle = object["title"] as? String,
              let rawPoints = object["points"] as? [Any] else { throw KnowledgeStageError.invalidOutput }
        let title = strip(rawTitle)
        guard (1...120).contains(title.unicodeScalars.count), (1...6).contains(rawPoints.count) else { throw KnowledgeStageError.invalidOutput }
        let points = try rawPoints.map { item -> String in
            guard let text = item as? String, (1...800).contains(strip(text).unicodeScalars.count) else { throw KnowledgeStageError.invalidOutput }
            return strip(text)
        }
        return ClipSummaryOutput(title: title, points: points)
    }

    static func strip(_ value: String) -> String { value.trimmingCharacters(in: .whitespacesAndNewlines) }
    static func hasText(_ detail: ClipDetail) -> Bool { detail.sentences.contains { !strip($0.text).isEmpty } }
}

struct ClipSummaryRecord {
    let requestID: String
    let fingerprint: String
    let status: String
    let summary: ClipSummaryOutput?
    let error: String?
}

extension LibraryDatabase {
    func clipDetail(id: String) throws -> ClipDetail {
        guard ManagedClipFiles.valid(id), let clip = try clips(clipID: id).first else { throw ClipError.notFound }
        let source = try displayTranscript(episodeID: clip.episode_id)
        let layer = source?.timingStatus == "word_timestamps" && source?.sourceKind == "transcript_corrected" ? "corrected" : "raw"
        return ClipDetail(clip: clip, sentences: try clipSentences(episodeID: clip.episode_id, start: clip.start_seconds, end: clip.end_seconds),
                          source_layer: layer)
    }

    func clipSummary(_ clipID: String) throws -> ClipSummaryRecord? {
        guard let row = try query("SELECT request_id,input_sha256,status,summary_json,error FROM clip_summaries WHERE clip_id=?", [clipID]).first,
              let request = row[0], let fingerprint = row[1], let status = row[2] else { return nil }
        let summary = try row[3].map { try JSONDecoder().decode(ClipSummaryOutput.self, from: Data($0.utf8)) }
        return ClipSummaryRecord(requestID: request, fingerprint: fingerprint, status: status, summary: summary, error: row[4])
    }

    func clipForSummaryRequest(_ requestID: String) throws -> String? {
        try query("SELECT clip_id FROM clip_summaries WHERE request_id=?", [requestID]).first?[0]
    }

    /// Desktop claim: a running attempt blocks; a success for the same evidence is reused; an ended
    /// request needs a new confirmation. Returns false when no new provider request is needed.
    func claimClipSummary(clipID: String, requestID: String, fingerprint: String, capabilityID: String) throws -> Bool {
        var claimed = false
        try transaction {
            if let owner = try clipForSummaryRequest(requestID), owner != clipID { throw ClipSummaryError.invalidRequest }
            if let current = try clipSummary(clipID) {
                if current.status == "RUNNING" { throw ClipSummaryError.running }
                if current.status == "SUCCEEDED" && current.fingerprint == fingerprint { return }
                if current.requestID == requestID { throw ClipSummaryError.attemptEnded }
            }
            try execute("""
                INSERT INTO clip_summaries(clip_id,request_id,input_sha256,status,capability_id,updated_at) VALUES(?,?,?,'RUNNING',?,?)
                ON CONFLICT(clip_id) DO UPDATE SET request_id=excluded.request_id,input_sha256=excluded.input_sha256,status='RUNNING',
                summary_json=NULL,run_id=NULL,error=NULL,capability_id=excluded.capability_id,updated_at=excluded.updated_at
                """, [clipID, requestID, fingerprint, capabilityID, String(Date().timeIntervalSince1970)])
            claimed = true
        }
        return claimed
    }

    func finishClipSummary(clipID: String, requestID: String, summary: ClipSummaryOutput?, error: String?) throws {
        let json = try summary.map { String(decoding: try JSONEncoder().encode($0), as: UTF8.self) }
        try execute("""
            UPDATE clip_summaries SET status=?,summary_json=?,run_id=?,error=?,updated_at=?
            WHERE clip_id=? AND request_id=? AND status='RUNNING'
            """, [summary == nil ? "FAILED" : "SUCCEEDED", json, summary == nil ? nil : requestID, error,
                  String(Date().timeIntervalSince1970), clipID, requestID])
    }

    func clipSummaryClaimIsCurrent(clipID: String, requestID: String, fingerprint: String) throws -> Bool {
        guard let current = try clipSummary(clipID), current.status == "RUNNING", current.requestID == requestID,
              current.fingerprint == fingerprint else { return false }
        return try ClipSummaryContract.source(clipDetail(id: clipID)).fingerprint == fingerprint
    }
}

/// Explicitly confirmed summary over the current Clip's transcript only; reads never call a model.
public actor ClipSummaryService {
    static let interruptedError = "Generation was interrupted; the provider outcome is unknown. Confirm a new attempt before retrying."
    static let failedError = "Clip summary failed; review the AI run"
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: (any ProviderHTTPTransport)?
    private let catalog: ProductionPromptCatalog
    private var workers: [String: Task<Void, Never>] = [:]

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService) throws {
        try self.init(writer: writer, settings: settings, transport: nil)
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, transport: (any ProviderHTTPTransport)?) throws {
        self.writer = writer; self.settings = settings; self.transport = transport
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        // A new process cannot still be generating: expose the unknown outcome, never resubmit it.
        try database.execute("UPDATE clip_summaries SET status='FAILED',error=?,updated_at=? WHERE status='RUNNING'",
                             [Self.interruptedError, String(Date().timeIntervalSince1970)])
    }

    public func state(clipID: String) throws -> ClipSummaryState {
        let detail = try database.clipDetail(id: clipID)
        guard let record = try database.clipSummary(clipID) else { return .notStarted }
        let stale = record.fingerprint != ClipSummaryContract.source(detail).fingerprint
        return ClipSummaryState(status: stale && record.status != "RUNNING" ? "STALE" : record.status,
                                summary: stale ? nil : record.summary, run_id: record.status == "SUCCEEDED" ? record.requestID : nil,
                                error: record.error)
    }

    /// Waits for the result, like desktop `generate`.
    public func generate(clipID: String, requestID: String, capabilityID: String, confirmed: Bool) async throws -> ClipSummaryState {
        if let prepared = try await prepare(clipID: clipID, requestID: requestID, capabilityID: capabilityID, confirmed: confirmed) {
            await run(prepared)
        }
        return try state(clipID: clipID)
    }

    /// Persists RUNNING before returning; the confirmed request completes while the App runs.
    public func enqueue(clipID: String, requestID: String, capabilityID: String, confirmed: Bool) async throws -> ClipSummaryState {
        if let prepared = try await prepare(clipID: clipID, requestID: requestID, capabilityID: capabilityID, confirmed: confirmed) {
            workers[clipID] = Task { await self.run(prepared) }
        }
        return try state(clipID: clipID)
    }

    /// Rejects an absent, disabled or unregistered model before any media or claim is created.
    public func requireCapability(_ capabilityID: String) throws {
        _ = try Self.activeCapability(database, capabilityID)
    }

    /// Only a registered, active model whose profile is still enabled may receive Clip text.
    static func activeCapability(_ database: LibraryDatabase, _ id: String) throws -> ResponsesKnowledgeCapability {
        do { return try database.requireActiveResponsesCapability(id: id).capability }
        catch is KnowledgeCapabilityError { throw ClipSummaryError.modelUnavailable }
    }

    func waitForWorkers() async { for worker in workers.values { await worker.value } }

    private struct Prepared {
        let clipID: String
        let requestID: String
        let capabilityID: String
        let fingerprint: String
        let request: KnowledgeStageRequest
        let capability: ResponsesKnowledgeCapability
    }

    private func prepare(clipID: String, requestID: String, capabilityID: String, confirmed: Bool) async throws -> Prepared? {
        guard confirmed else { throw ClipSummaryError.confirmationRequired }
        guard let request = UUID(uuidString: requestID)?.uuidString, await settings.usesWriter(writer) else { throw ClipSummaryError.invalidRequest }
        let detail = try database.clipDetail(id: clipID)
        guard ClipSummaryContract.hasText(detail) else { throw ClipSummaryError.noTranscript }
        let (source, fingerprint) = ClipSummaryContract.source(detail)
        guard source.unicodeScalars.count <= 100_000 else { throw ClipSummaryError.tooLarge }
        let capability = try Self.activeCapability(database, capabilityID)
        let limits = capability.limits
        let stage = try KnowledgeStageRequest(profile: .init(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true),
            prompt: try catalog.prompt("clip.summary").render(["clip_json": source]),
            maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 8 * 1024 * 1024, responseFormat: .jsonObject)
        guard try database.claimClipSummary(clipID: clipID, requestID: request, fingerprint: fingerprint, capabilityID: capabilityID) else {
            return nil
        }
        return Prepared(clipID: clipID, requestID: request, capabilityID: capabilityID, fingerprint: fingerprint, request: stage, capability: capability)
    }

    private func requireCurrent(_ prepared: Prepared) throws {
        guard try database.clipSummaryClaimIsCurrent(clipID: prepared.clipID, requestID: prepared.requestID,
                                                     fingerprint: prepared.fingerprint) else { throw ClipSummaryError.attemptEnded }
        _ = try database.requireActiveResponsesCapability(id: prepared.capabilityID)
    }

    private func run(_ prepared: Prepared) async {
        do {
            let port = try KnowledgePorts.make(capability: prepared.capability, settings: settings, transport: transport)
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 1024 * 1024) { _ in
                try await self.requireCurrent(prepared)
            }
            let output = try await executor.run(prepared.request, validate: ClipSummaryContract.validate)
            try requireCurrent(prepared)
            try database.finishClipSummary(clipID: prepared.clipID, requestID: prepared.requestID, summary: output, error: nil)
        } catch {
            // Provider details stay out of stored content; the failed status is the recovery surface.
            try? database.finishClipSummary(clipID: prepared.clipID, requestID: prepared.requestID, summary: nil, error: Self.failedError)
        }
        workers[prepared.clipID] = nil
    }
}
