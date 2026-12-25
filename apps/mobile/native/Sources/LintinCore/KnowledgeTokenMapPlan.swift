import CryptoKit
import Foundation

enum KnowledgeTokenPlanError: Error, Equatable {
    case invalidSource, resourceLimit, unsplittable, inconsistentRequest, incompleteResults
}

/// Exact complete-request admission, not a tokenizer or an alternate knowledge prompt.
/// The caller renders the existing production map prompt with all metadata/anchors/language.
/// Planning counts can send text and must use the confirmed, database-bound executor.
struct KnowledgeTokenMapPlan {
    struct Limits {
        let maximumSourceBytes: Int
        let maximumChunks: Int
        let maximumMeasurements: Int
    }
    struct Span: Equatable {
        let sourceIndex: Int
        let startScalar: Int
        let endScalar: Int
        var json: [String: Int] {
            ["source_index": sourceIndex, "start_scalar": startScalar, "end_scalar": endScalar]
        }
    }
    struct Candidate {
        let sourceFingerprint: String
        let chunk: KnowledgeMapChunks.Chunk
        let count: Int
        let spans: [Span]
        var payload: [String: Any] {
            var value = chunk.payload(count: count)
            value["source_fingerprint"] = sourceFingerprint
            value["source_spans"] = spans.map(\.json)
            return value
        }
    }
    struct AdmittedChunk {
        let candidate: Candidate
        let request: KnowledgeStageRequest
        let measurement: KnowledgeTokenMeasurement
    }
    struct Result {
        let planFingerprint: String
        let chunkIndex: Int
        let requestFingerprint: String
        let output: Any
    }
    struct Reduction {
        let request: KnowledgeStageRequest
        let measurement: KnowledgeTokenMeasurement
    }

    let fingerprint: String
    let chunks: [AdmittedChunk]
    let measurementCount: Int
    private init(chunks: [AdmittedChunk], measurementCount: Int) {
        self.chunks = chunks; self.measurementCount = measurementCount
        let identity = [chunks[0].candidate.sourceFingerprint] + chunks.map { $0.request.fingerprint }
        fingerprint = Self.digest(Data(identity.joined(separator: "\n").utf8))
    }

    /// Bisection is only a search strategy. Every final request is measured with its FINAL
    /// index/count/metadata; token counts need not be monotonic. Nothing is silently omitted.
    /// `initialGroups` seeds the plan with desktop's 48,000-character chunks (consecutive piece ranges). Without a
    /// provider count (desktop-parity admission) nothing is ever split, so these are exactly the desktop chunks.
    static func build(sources: [KnowledgeMapChunks.Piece], limits: Limits,
                      executor: KnowledgeStageExecutor, initialGroups: [Range<Int>]? = nil,
                      makeRequest: (Candidate) throws -> KnowledgeStageRequest) async throws -> Self {
        try Task.checkCancellation()
        guard !sources.isEmpty, limits.maximumSourceBytes > 0,
              limits.maximumChunks > 0, limits.maximumMeasurements > 0 else { throw KnowledgeTokenPlanError.invalidSource }
        var remainingBytes = limits.maximumSourceBytes
        for source in sources {
            for value in [source.title, source.text] {
                guard value.utf8.count <= remainingBytes else { throw KnowledgeTokenPlanError.resourceLimit }
                remainingBytes -= value.utf8.count
            }
        }
        // Foundation may raise an Objective-C exception for non-finite JSON numbers;
        // Swift catch cannot intercept it. Validate each record before serialization.
        // Bound the canonical array incrementally, including metadata and punctuation.
        guard limits.maximumSourceBytes >= 2 else { throw KnowledgeTokenPlanError.resourceLimit }
        var sourceData = Data("[".utf8)
        for (index, source) in sources.enumerated() {
            try Task.checkCancellation()
            let object = source.json
            guard JSONSerialization.isValidJSONObject(object) else { throw KnowledgeTokenPlanError.invalidSource }
            let encoded: Data
            do { encoded = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) }
            catch { throw KnowledgeTokenPlanError.invalidSource }
            let separatorBytes = index == 0 ? 0 : 1
            let available = limits.maximumSourceBytes - sourceData.count - 1 - separatorBytes
            guard encoded.count <= available else { throw KnowledgeTokenPlanError.resourceLimit }
            if index > 0 { sourceData.append(contentsOf: ",".utf8) }
            sourceData.append(encoded)
        }
        sourceData.append(contentsOf: "]".utf8)
        let sourceFingerprint = digest(sourceData)
        let scalars = sources.map { Array($0.text.unicodeScalars) }
        let allSpans = scalars.enumerated().map { Span(sourceIndex: $0.offset, startScalar: 0, endScalar: $0.element.count) }
        var groups = [allSpans]
        if let initialGroups {
            guard !initialGroups.isEmpty, initialGroups.first?.lowerBound == 0, initialGroups.last?.upperBound == sources.count,
                  zip(initialGroups, initialGroups.dropFirst()).allSatisfy({ $0.upperBound == $1.lowerBound }),
                  initialGroups.allSatisfy({ !$0.isEmpty }) else { throw KnowledgeTokenPlanError.invalidSource }
            groups = initialGroups.map { Array(allSpans[$0]) }
        }
        var measurements = 0
        var requestIdentity: KnowledgeStageRequest?
        var countIdentity: KnowledgeTokenMeasurement?
        while true {
            try Task.checkCancellation()
            var next: [[Span]] = [], admitted: [AdmittedChunk] = [], didSplit = false
            for (index, spans) in groups.enumerated() {
                try Task.checkCancellation()
                let pieces = spans.map { span -> KnowledgeMapChunks.Piece in
                    let source = sources[span.sourceIndex]
                    return .init(title: source.title, sectionOrder: source.sectionOrder, paragraphIndex: source.paragraphIndex,
                        pieceIndex: source.pieceIndex, startSeconds: source.startSeconds,
                        text: String(String.UnicodeScalarView(scalars[span.sourceIndex][span.startScalar..<span.endScalar])))
                }
                let candidate = try Candidate(sourceFingerprint: sourceFingerprint,
                    chunk: KnowledgeMapChunks.makeChunk(index: index + 1, pieces: pieces), count: groups.count, spans: spans)
                do {
                    let request = try makeRequest(candidate)
                    guard request.prompt.promptID == "episode.knowledge.map" else { throw KnowledgeTokenPlanError.inconsistentRequest }
                    if let first = requestIdentity {
                        guard first.provider == request.provider, first.providerRevision == request.providerRevision,
                              first.prompt.version == request.prompt.version,
                              first.maximumOutputTokens == request.maximumOutputTokens else { throw KnowledgeTokenPlanError.inconsistentRequest }
                    } else { requestIdentity = request }
                    guard measurements < limits.maximumMeasurements else { throw KnowledgeTokenPlanError.resourceLimit }
                    measurements += 1
                    let measurement = try await executor.admit(request)
                    if let first = countIdentity {
                        guard first.limits == measurement.limits, first.method == measurement.method,
                              first.counterVersion == measurement.counterVersion else { throw KnowledgeStageError.mismatchedMeasurement }
                    } else { countIdentity = measurement }
                    admitted.append(.init(candidate: candidate, request: request, measurement: measurement))
                    next.append(spans)
                } catch let error as KnowledgeStageError where [.inputLimit, .contextLimit, .requestTooLarge].contains(error) {
                    next.append(contentsOf: try split(spans)); didSplit = true
                }
                guard next.count + groups.count - index - 1 <= limits.maximumChunks else { throw KnowledgeTokenPlanError.resourceLimit }
            }
            if !didSplit {
                try validateCoverage(groups, scalarCounts: scalars.map(\.count))
                guard Set(admitted.map { $0.request.fingerprint }).count == admitted.count else {
                    throw KnowledgeTokenPlanError.inconsistentRequest
                }
                return Self(chunks: admitted, measurementCount: measurements)
            }
            groups = next // Re-render/re-measure all chunks because count-dependent prompt bytes changed.
        }
    }

    /// Complete, identity-bound join. Asynchronous completion order is not source order.
    /// Shape validation here is NOT semantic/evidence proof; callers retain domain validators.
    func aggregate(_ results: [Result]) throws -> [[String: Any]] {
        guard results.count == chunks.count else { throw KnowledgeTokenPlanError.incompleteResults }
        var byIndex: [Int: Result] = [:]
        for result in results {
            guard result.planFingerprint == fingerprint, (1...chunks.count).contains(result.chunkIndex),
                  byIndex[result.chunkIndex] == nil,
                  chunks[result.chunkIndex - 1].request.fingerprint == result.requestFingerprint else {
                throw KnowledgeTokenPlanError.incompleteResults
            }
            byIndex[result.chunkIndex] = result
        }
        let ordered = chunks.map { byIndex[$0.candidate.chunk.index]!.output }
        var output = try KnowledgeMapChunks.aggregate(chunks.map { $0.candidate.chunk }, outputs: ordered)
        for index in output.indices {
            output[index]["source_fingerprint"] = chunks[index].candidate.sourceFingerprint
            output[index]["source_spans"] = chunks[index].candidate.spans.map(\.json)
        }
        return output
    }

    /// Admit the whole existing reduce prompt. No truncation or invented recursive reduction.
    /// If it cannot fit, callers must retain checkpoints and report the explicit budget failure.
    func admitReduction(results: [Result], executor: KnowledgeStageExecutor,
                        makeRequest: ([[String: Any]]) throws -> KnowledgeStageRequest) async throws -> Reduction {
        try Task.checkCancellation()
        let request = try makeRequest(aggregate(results))
        guard request.prompt.promptID == "episode.knowledge.reduce",
              request.provider == chunks[0].request.provider,
              request.providerRevision == chunks[0].request.providerRevision else { throw KnowledgeTokenPlanError.inconsistentRequest }
        let measurement = try await executor.admit(request)
        let mapMeasurement = chunks[0].measurement
        guard measurement.limits == mapMeasurement.limits, measurement.method == mapMeasurement.method,
              measurement.counterVersion == mapMeasurement.counterVersion else { throw KnowledgeStageError.mismatchedMeasurement }
        return .init(request: request, measurement: measurement)
    }

    private static func split(_ spans: [Span]) throws -> [[Span]] {
        if spans.count > 1 {
            let middle = spans.count / 2
            return [Array(spans[..<middle]), Array(spans[middle...])]
        }
        let span = spans[0]
        guard span.endScalar - span.startScalar > 1 else { throw KnowledgeTokenPlanError.unsplittable }
        let middle = span.startScalar + (span.endScalar - span.startScalar) / 2
        return [[.init(sourceIndex: span.sourceIndex, startScalar: span.startScalar, endScalar: middle)],
                [.init(sourceIndex: span.sourceIndex, startScalar: middle, endScalar: span.endScalar)]]
    }

    private static func validateCoverage(_ groups: [[Span]], scalarCounts: [Int]) throws {
        var source = 0, offset = 0
        for span in groups.flatMap({ $0 }) {
            guard source < scalarCounts.count, span.sourceIndex == source, span.startScalar == offset,
                  span.endScalar >= offset, span.endScalar <= scalarCounts[source] else { throw KnowledgeTokenPlanError.invalidSource }
            offset = span.endScalar
            if offset == scalarCounts[source] { source += 1; offset = 0 }
        }
        guard source == scalarCounts.count, offset == 0 else { throw KnowledgeTokenPlanError.invalidSource }
    }
    private static func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}
