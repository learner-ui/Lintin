import Foundation

public enum ClipBoundaryError: Error, Equatable {
    case confirmationRequired, invalidRequest, anchorUnavailable, invalidIdentifiers, invalidTimestamps, contextTooLarge
    case invalidOutput, busy, modelUnavailable
}

public struct ClipRange: Codable, Equatable, Sendable {
    public let start_seconds: Double
    public let end_seconds: Double
    public let run_id: String
}

/// Desktop `ClipBoundaryService` rules over canonical source units. The model may only pick
/// existing unit IDs that include the anchor and form a complete exchange of at most ten minutes.
struct ClipBoundaryPlan {
    struct Unit: Equatable { let id: Int; let text: String; let start: Double; let end: Double; let speaker: String? }
    let anchorID: Int
    let candidates: [Unit]
    let source: String

    init(units: [Unit], anchorID: Int) throws {
        guard let index = units.firstIndex(where: { $0.id == anchorID }) else { throw ClipBoundaryError.anchorUnavailable }
        let anchor = units[index]
        let window = units[max(0, index - 40)..<min(units.count, index + 60)]
        guard window.allSatisfy({ $0.start.isFinite && $0.end.isFinite }) else { throw ClipBoundaryError.invalidTimestamps }
        let candidates = window.filter { $0.end >= anchor.start - 300 && $0.start <= anchor.end + 300 }
        let ids = candidates.map(\.id)
        guard ids.contains(anchorID), Set(ids).count == ids.count else { throw ClipBoundaryError.invalidIdentifiers }
        let value = PromptInputJSON.object([
            ("anchor_id", .integer(anchorID)),
            ("focus_start_id", .integer(units[max(0, index - 14)].id)),
            ("focus_end_id", .integer(units[min(units.count - 1, index + 19)].id)),
            ("sentences", .array(candidates.map { unit in
                .object([("id", .integer(unit.id)), ("text", .string(unit.text)), ("start_seconds", .number(unit.start)),
                         ("end_seconds", .number(unit.end)), ("speaker", unit.speaker.map(PromptInputJSON.string) ?? .null)])
            })),
            ("has_before", .bool(candidates.first?.id != units.first?.id)),
            ("has_after", .bool(candidates.last?.id != units.last?.id)),
        ])
        let source = value.encoded()
        guard source.unicodeScalars.count <= 50_000 else { throw ClipBoundaryError.contextTooLarge }
        self.anchorID = anchorID
        self.candidates = Array(candidates)
        self.source = source
    }

    /// Returns the validated normalized output: `{"start_id","end_id","complete":true}`.
    func validate(_ value: Any) throws -> (start: Int, end: Int) {
        guard let object = value as? [String: Any], (object["complete"] as? NSNumber).map(Self.isBool) == true,
              object["complete"] as? Bool == true,
              let start = Self.integer(object["start_id"]), let end = Self.integer(object["end_id"]) else {
            throw ClipBoundaryError.invalidOutput
        }
        let ids = candidates.map(\.id)
        guard let first = ids.firstIndex(of: start), let last = ids.firstIndex(of: end), let anchor = ids.firstIndex(of: anchorID),
              first <= anchor, anchor <= last else { throw ClipBoundaryError.invalidOutput }
        var previous = -1.0
        for unit in candidates[first...last] {
            guard unit.start.isFinite, unit.end.isFinite, unit.start >= 0, unit.start < unit.end, unit.start >= previous else {
                throw ClipBoundaryError.invalidOutput
            }
            previous = unit.start
        }
        let length = candidates[last].end - candidates[first].start
        guard length > 0, length <= 600 else { throw ClipBoundaryError.invalidOutput }
        return (start, end)
    }

    func range(start: Int, end: Int, runID: String) -> ClipRange {
        let units = Dictionary(uniqueKeysWithValues: candidates.map { ($0.id, $0) })
        return ClipRange(start_seconds: units[start]!.start, end_seconds: units[end]!.end, run_id: runID)
    }

    private static func isBool(_ number: NSNumber) -> Bool { CFGetTypeID(number) == CFBooleanGetTypeID() }

    /// Python `type(value) is int`: JSON integers only; booleans and floats such as 3.0 are rejected.
    private static func integer(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, !isBool(number),
              ["q", "l", "i", "s"].contains(String(cString: number.objCType)) else { return nil }
        return number.intValue
    }
}

/// Explicitly confirmed contextual selection. Identical complete requests may reuse a validated
/// success; a request interrupted by process exit becomes RESULT_UNKNOWN and is never resent.
public actor ClipBoundaryService {
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: (any ProviderHTTPTransport)?
    private let catalog: ProductionPromptCatalog
    private var running = false

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService) throws {
        try self.init(writer: writer, settings: settings, transport: nil)
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, transport: (any ProviderHTTPTransport)?) throws {
        self.writer = writer; self.settings = settings; self.transport = transport
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        try database.execute("UPDATE clip_boundary_runs SET status='RESULT_UNKNOWN',finished_at=? WHERE status='IN_FLIGHT'",
                             [String(Date().timeIntervalSince1970)])
    }

    public func plan(episodeID: Int, anchorID: Int, capabilityID: String, confirmed: Bool, projectionID: String? = nil) async throws -> ClipRange {
        guard confirmed else { throw ClipBoundaryError.confirmationRequired }
        guard episodeID > 0, anchorID >= 0, await settings.usesWriter(writer) else { throw ClipBoundaryError.invalidRequest }
        guard !running else { throw ClipBoundaryError.busy }
        running = true
        defer { running = false }
        guard let source = try database.displayTranscript(episodeID: episodeID) else { throw ClipBoundaryError.anchorUnavailable }
        guard source.timingStatus != "unavailable" else { throw ClipBoundaryError.invalidTimestamps }
        if source.timingStatus == "word_timestamps" || projectionID != nil {
            guard source.projectionID == projectionID else { throw ClipBoundaryError.anchorUnavailable }
        }
        let plan = try ClipBoundaryPlan(units: try units(source: source), anchorID: anchorID)
        let capability: ResponsesKnowledgeCapability
        do { capability = try database.requireActiveResponsesCapability(id: capabilityID).capability }
        catch is KnowledgeCapabilityError { throw ClipBoundaryError.modelUnavailable }
        let limits = capability.limits
        let request = try KnowledgeStageRequest(profile: .init(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true),
            prompt: try catalog.prompt("clip.boundary").render(["context_json": plan.source]),
            maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 8 * 1024 * 1024, responseFormat: .jsonObject)
        for cached in try database.query("""
            SELECT id,output_json FROM clip_boundary_runs WHERE request_fingerprint=? AND status='SUCCEEDED' ORDER BY created_at DESC
            """, [request.fingerprint]) {
            guard let id = cached[0], let json = cached[1],
                  let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)),
                  let chosen = try? plan.validate(object) else { continue }
            return plan.range(start: chosen.start, end: chosen.end, runID: id)
        }
        let runID = UUID().uuidString.lowercased()
        try database.execute("INSERT INTO clip_boundary_runs(id,episode_id,request_fingerprint,status,capability_id,created_at) VALUES(?,?,?,'IN_FLIGHT',?,?)",
                             [runID, String(episodeID), request.fingerprint, capabilityID, String(Date().timeIntervalSince1970)])
        do {
            let port = try KnowledgePorts.make(capability: capability, settings: settings, transport: transport)
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 64 * 1024) { _ in
                try await self.requireCurrent(runID: runID, capabilityID: capabilityID, source: source)
            }
            let chosen = try await executor.run(request, validate: plan.validate)
            let output = PromptInputJSON.object([("start_id", .integer(chosen.start)), ("end_id", .integer(chosen.end)),
                                                 ("complete", .bool(true))]).encoded()
            try finish(runID: runID, status: "SUCCEEDED", output: output)
            return plan.range(start: chosen.start, end: chosen.end, runID: runID)
        } catch {
            try? finish(runID: runID, status: "FAILED", output: nil)
            if error is CancellationError { throw error }
            if let error = error as? KnowledgeStageError, error == .invalidOutput { throw ClipBoundaryError.invalidOutput }
            throw error
        }
    }

    private func requireCurrent(runID: String, capabilityID: String, source: TranscriptSummary) throws {
        guard try database.query("SELECT status FROM clip_boundary_runs WHERE id=?", [runID]).first?[0] == "IN_FLIGHT" else {
            throw ClipBoundaryError.invalidRequest
        }
        _ = try database.requireActiveResponsesCapability(id: capabilityID)
        guard try database.displayTranscript(episodeID: source.episodeID) == source else { throw ClipBoundaryError.anchorUnavailable }
    }

    private func finish(runID: String, status: String, output: String?) throws {
        try database.execute("UPDATE clip_boundary_runs SET status=?,output_json=?,finished_at=? WHERE id=? AND status='IN_FLIGHT'",
                             [status, output, String(Date().timeIntervalSince1970), runID])
    }

    private func units(source: TranscriptSummary) throws -> [ClipBoundaryPlan.Unit] {
        let segments: [TranscriptSegment]
        if source.timingStatus == "word_timestamps" { segments = try database.episodeTranscriptSegments(source: source) }
        else { segments = try database.rawReadingTranscriptSegments(episodeID: source.episodeID) }
        return segments.map {
            .init(id: $0.index, text: $0.text, start: $0.start, end: $0.end, speaker: $0.speaker)
        }
    }
}
