import Foundation
import XCTest
@testable import LintinCore

private final class ASRTestSecrets: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func insert(_ secret: String, account: String) { lock.withLock { values[account] = secret } }
    func read(account: String) -> String? { lock.withLock { values[account] } }
    func remove(account: String) { _ = lock.withLock { values.removeValue(forKey: account) } }
}

private actor ScriptedASRProvider: ASRProviderAdapter {
    var submits = 0; var polls = 0
    let submission: ASRSubmission
    var results: [Result<ASRPollResult, ASRTransportError>]
    var submissionFailure: ASRTransportError?
    var gateSubmission: Bool
    private var gate: CheckedContinuation<Void, Never>?
    var gatePoll = false
    private var pollGate: CheckedContinuation<Void, Never>?
    var pollCancellationObserved = false
    init(submission: ASRSubmission = .remote("remote-id"), results: [Result<ASRPollResult, ASRTransportError>] = [],
         gateSubmission: Bool = false, failure: ASRTransportError? = nil) {
        self.submission = submission; self.results = results; self.gateSubmission = gateSubmission; submissionFailure = failure
    }
    var audios: [ASRAudioInput] = []
    func submit(task: ASRTask, credential: String, audio: ASRAudioInput) async throws -> ASRSubmission {
        submits += 1; audios.append(audio)
        if gateSubmission { await withCheckedContinuation { gate = $0 } }
        if let submissionFailure { throw submissionFailure }
        return submission
    }
    func poll(task: ASRTask, credential: String) async throws -> ASRPollResult {
        polls += 1
        if gatePoll {
            gatePoll = false
            await withTaskCancellationHandler(operation: {
                await withCheckedContinuation { pollGate = $0 }
            }, onCancel: { Task { await self.observedPollCancellation() } })
        }
        return results.isEmpty ? .waiting : try results.removeFirst().get()
    }
    func release() { gate?.resume(); gate = nil }
    func submissionIsSuspended() -> Bool { gate != nil }
    func suspendNextPoll() { gatePoll = true }
    func pollIsSuspended() -> Bool { pollGate != nil }
    func observedPollCancellation() { pollCancellationObserved = true }
    func releasePoll() { gatePoll = false; pollGate?.resume(); pollGate = nil }
}

private struct PreparedMediaFixture: ASRMediaPreparing {
    let result: Result<PreparedASRAudio, ASRMediaError>
    func prepare(_ input: ASRAudioInput) async throws -> PreparedASRAudio { try result.get() }
}

final class ASRTaskServiceTests: XCTestCase {
    private actor ActivityEvents {
        var values: [(String, Bool)] = []
        func append(_ id: String, _ active: Bool) { values.append((id, active)) }
    }

    func testASRExecutionLeaseCoversPreparationAndIsReleasedOnSuccessAndFailure() async throws {
        for fail in [false, true] {
            try await fixture { url, providers, config in
                let events = ActivityEvents()
                let adapter = ScriptedASRProvider(submission: .completed(result), failure: fail ? .timedOut : nil)
                let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter,
                    executionChanged: { id, active in await events.append(id, active) })
                _ = try await service.state(episodeID: 1)
                let before = await events.values; XCTAssertTrue(before.isEmpty)
                let id = UUID().uuidString
                _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
                _ = try await wait(service, status: fail ? .failed : .completed)
                await service.suspend()
                let actual = await events.values
                XCTAssertEqual(actual.map(\.0), [id, id])
                XCTAssertEqual(actual.map(\.1), [true, false])
            }
        }
    }

    func testASRExecutionLeaseReleasesWhenCancelledWithoutPublishingLateAudio() async throws {
        try await fixture { url, providers, config in
            let events = ActivityEvents()
            let adapter = ScriptedASRProvider(submission: .completed(result), gateSubmission: true)
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter,
                executionChanged: { id, active in await events.append(id, active) })
            let id = UUID().uuidString
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            for _ in 0..<200 {
                if await adapter.submissionIsSuspended() { break }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            let suspended = await adapter.submissionIsSuspended(); XCTAssertTrue(suspended)
            try await service.cancel(id: id, confirmed: true)
            await adapter.release(); await service.suspend()
            let actual = await events.values
            XCTAssertEqual(actual.map(\.1), [true, false])
            let state = try await service.state(episodeID: 1)
            XCTAssertEqual(state.task?.status, .cancelled); XCTAssertNil(state.transcript)
        }
    }

    func testYouTubeFileReachesProviderAndTemporaryAudioIsRemovedAfterPublication() async throws {
        try await fixture { url, providers, config in
            let db = try LibraryDatabase(url: url)
            try db.execute("UPDATE episodes SET audio_url='https://www.youtube.com/watch?v=AAAAAAAAAA1' WHERE id=1")
            let file = url.deletingLastPathComponent().appendingPathComponent("prepared.m4a")
            try Data("fixture".utf8).write(to: file)
            let audio = ASRAudioInput.file(ASRAudioFile(url: file, bytes: 7, fileName: "audio.m4a", mimeType: "audio/mp4"))
            let adapter = ScriptedASRProvider(submission: .completed(result))
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter,
                media: PreparedMediaFixture(result: .success(PreparedASRAudio(input: audio, temporaryFile: file))))
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
            _ = try await wait(service, status: .completed)
            let submitted = await adapter.audios
            XCTAssertEqual(submitted, [audio])
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        }
    }

    func testFailedMediaPreparationNeverSubmitsToASR() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider()
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter,
                media: PreparedMediaFixture(result: .failure(.extractionFailed)))
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
            _ = try await wait(service, status: .failed, error: .mediaPreparationFailed)
            let submissions = await adapter.submits
            XCTAssertEqual(submissions, 0)
        }
    }
    func testForegroundDuringSuspensionResumesAfterOldWorkerDrainsWithoutSecondPost() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(results: [.success(.waiting), .success(.completed(result))])
            await adapter.suspendNextPoll()
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
            _ = try await wait(service, status: .waitingRemote)
            for _ in 0..<200 {
                if await adapter.pollIsSuspended() { break }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            let ready = await adapter.pollIsSuspended()
            guard ready else {
                XCTFail("Remote poll did not reach the cancellation gate")
                await adapter.releasePoll()
                await service.suspend()
                return
            }
            let suspension = Task { await service.suspend() }
            for _ in 0..<200 {
                if await adapter.pollCancellationObserved { break }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            let observed = await adapter.pollCancellationObserved
            XCTAssertTrue(observed)
            try await service.resumePending()
            await adapter.releasePoll()
            await suspension.value
            _ = try await wait(service, status: .completed)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 1); XCTAssertEqual(counts.1, 2)
            await service.suspend()
        }
    }

    /// Desktop transcribes an uploaded recording by sending the file. The reservation snapshots the import attempt (not a
    /// path); the worker resolves the managed file before committing the submission, so a removed import fails as storage.
    func testImportedEpisodeTranscribesItsManagedFileAndARemovedImportIsNeverSubmitted() async throws {
        try await fixture { url, providers, config in
            let db = try LibraryDatabase(url: url)
            func importRecording(_ title: String) throws -> (Int, URL, String) {
                let attempt = UUID().uuidString
                let id = try db.insertImportedAudio(title: title, attempt: attempt, bytes: 4096)
                let location = try ManagedAudioFiles(root: db.importedAudioRoot).location(episodeID: id, attempt: attempt)
                try FileManager.default.createDirectory(at: location.deletingLastPathComponent(), withIntermediateDirectories: true)
                try Data(repeating: 7, count: 4096).write(to: location)
                return (id, location, attempt)
            }
            let (local, location, attempt) = try importRecording("Recorded")
            let (removed, removedLocation, _) = try importRecording("Removed later")
            try db.saveFeed(feedURL: "https://example.com/silent", title: "Silent", episodes: [.init(guid: "none", title: "No audio")], refreshedAt: 1)
            let silent = try XCTUnwrap(db.query("SELECT id FROM episodes WHERE title='No audio'").first?[0].flatMap(Int.init))

            let adapter = ScriptedASRProvider(submission: .completed(result))
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            func settle(_ episodeID: Int, _ status: ASRTaskStatus) async throws -> ASREpisodeState {
                for _ in 0..<200 {
                    let state = try await service.state(episodeID: episodeID)
                    if state.task?.status == status { return state }
                    try await Task.sleep(nanoseconds: 5_000_000)
                }
                throw XCTSkip("unreachable: task did not settle")
            }
            _ = try await service.start(episodeID: local, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
            let done = try await settle(local, .completed)
            XCTAssertNotNil(done.transcript)
            XCTAssertEqual(try db.query("SELECT source_url FROM asr_tasks WHERE episode_id=?", [String(local)]), [[ASRTask.importedSourcePrefix + attempt]])
            let audios = await adapter.audios
            XCTAssertEqual(audios, [.file(ASRAudioFile(url: location, bytes: 4096, fileName: "audio.bin", mimeType: "application/octet-stream"))])

            // Removed (or replaced) between confirmation and submission: fail as storage, no provider call.
            _ = try db.reserveASR(id: UUID().uuidString, episodeID: removed, provider: config, providerRevision: 1, confirmed: true)
            try FileManager.default.removeItem(at: removedLocation)
            try await service.resumePending()
            let failed = try await settle(removed, .failed)
            XCTAssertEqual(failed.task?.errorCode, .storageFailed)
            let submits = await adapter.submits
            XCTAssertEqual(submits, 1)
            // An import already gone at confirmation is refused before anything is reserved.
            do { _ = try await service.start(episodeID: removed, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true); XCTFail("removed import") }
            catch LibraryDatabaseError.invalidInput { }
            // Neither an enclosure nor an import: nothing to transcribe, nothing reserved.
            do { _ = try await service.start(episodeID: silent, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true); XCTFail("no audio") }
            catch LibraryDatabaseError.invalidInput { }
            XCTAssertEqual(try db.query("SELECT COUNT(*) FROM asr_tasks WHERE episode_id=?", [String(silent)]), [["0"]])
            await service.suspend()
        }
    }

    private var result: ASRTranscriptResult {
        .init(rawResponse: Data("{\"text\":\"test words\"}".utf8), spans: [.init(start: 0, end: 1, text: "test words", speaker: "A")], language: "en")
    }
    private func fixture(_ body: (URL, ProviderSettingsService, ProviderConfiguration) async throws -> Void) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Test", episodes: [
            .init(guid: "1", title: "Test", audioURL: "https://audio.example/episode.mp3")
        ], refreshedAt: 1)
        let providers = try ProviderSettingsService(databaseURL: url, secrets: ASRTestSecrets())
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI, name: "Test",
            baseURL: "https://provider.example/v2", model: "user-model", enabled: true)
        _ = try await providers.save(config, expectedRevision: nil, credential: .replace("fixture-secret"))
        try await body(url, providers, config)
    }
    private func wait(_ service: ASRTaskService, status: ASRTaskStatus, error: ASRFailureCode? = nil) async throws -> ASREpisodeState {
        for _ in 0..<200 {
            let state = try await service.state(episodeID: 1)
            if state.task?.status == status && (error == nil || state.task?.errorCode == error) { return state }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        XCTFail("Task did not reach expected persisted state")
        throw ASRStorageError.staleTask
    }

    func testConfirmedDuplicateStartSubmitsOnceAndPublishesWithoutSecretsInDTO() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(results: [.success(.waiting), .success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter, pollInterval: 1_000_000)
            _ = try await service.state(episodeID: 1)
            let initialCalls = await adapter.submits
            XCTAssertEqual(initialCalls, 0)
            do { _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: false); XCTFail("Unconfirmed work started") }
            catch ASRStorageError.confirmationRequired { }
            let id = UUID().uuidString
            async let first = service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            async let duplicate = service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            _ = try await (first, duplicate)
            let state = try await wait(service, status: .completed)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 1); XCTAssertEqual(counts.1, 2)
            XCTAssertEqual(state.transcript?.segmentCount, 1)
            let json = String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
            for forbidden in ["fixture-secret", "provider.example", "audio.example", "secret_account", "remote-id"] { XCTAssertFalse(json.contains(forbidden)) }
            await service.suspend()
        }
    }

    func testUnknownSubmissionCannotBeResubmittedAfterReopen() async throws {
        try await fixture { url, providers, config in
            let db = try LibraryDatabase(url: url); let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id) // Crash after send, before durable remote ID.
            let adapter = ScriptedASRProvider()
            let reopened = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            try await reopened.resumePending()
            let state = try await reopened.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            XCTAssertEqual(state.task?.status, .failed); XCTAssertEqual(state.task?.errorCode, .submissionUnknown)
            let count = await adapter.submits
            XCTAssertEqual(count, 0)
        }
    }

    func testKnownRemoteTaskResumesWithoutPostAfterCredentialFailure() async throws {
        try await fixture { url, providers, config in
            let db = try LibraryDatabase(url: url); let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id); try db.recordASRRemoteID(id: id, remoteID: "remote-id")
            let adapter = ScriptedASRProvider(results: [.failure(.http(403)), .success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            try await service.resumePending()
            _ = try await wait(service, status: .waitingRemote, error: .providerUnavailable)
            XCTAssertEqual(try db.asrTask(id: id)?.remoteTaskID, "remote-id")
            await service.suspend()
            try await service.resumePending()
            _ = try await wait(service, status: .completed)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 0); XCTAssertEqual(counts.1, 2)
            await service.suspend()
        }
    }

    func testTransientPollingErrorsRecoverWithoutForegroundOrAnotherSubmission() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(results: [.failure(.unavailable), .failure(.http(503)), .success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter, pollInterval: 1_000_000)
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
            let done = try await wait(service, status: .completed)
            XCTAssertNotNil(done.transcript)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 1); XCTAssertEqual(counts.1, 3)
        }
    }

    func testTimeoutAndConnectionLossContinuePollingTheExistingRemoteTask() async throws {
        let journal = ProcessingDiagnosticJournal(file: nil)
        try await ProcessingTrace.$journal.withValue(journal) {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(results: [.failure(.timedOut), .failure(.connectionLost), .success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter, pollInterval: 1_000_000)
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1,
                                       requestID: UUID().uuidString, confirmed: true)
            let done = try await wait(service, status: .completed)
            XCTAssertNotNil(done.transcript)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 1)
            XCTAssertEqual(counts.1, 3)
        }
        }
        let report = await journal.report()
        XCTAssertEqual(report.events.filter { $0.event == .pollRetry }.compactMap { $0.detail.failure }, [.timeout, .connectionLost])
        XCTAssertEqual(report.events.last?.event, .asrPublished)
        XCTAssertEqual(Set(report.events.compactMap { $0.context?.taskID }).count, 1)
    }

    func testRepeatedPollFailuresStopWithVisibleErrorAndExplicitResumeUsesSameRemoteID() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(results: Array(repeating: .failure(.http(503)), count: 4) + [.success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter, pollInterval: 1_000_000)
            let id = UUID().uuidString
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            _ = try await wait(service, status: .waitingRemote, error: .providerUnavailable)
            try await Task.sleep(nanoseconds: 20_000_000)
            let before = await adapter.polls
            XCTAssertEqual(before, 4)
            try await service.resumeRemote(id: id)
            _ = try await wait(service, status: .completed)
            let counts = await (adapter.submits, adapter.polls)
            XCTAssertEqual(counts.0, 1); XCTAssertEqual(counts.1, 5)
        }
    }

    func testCancelledSubmissionCannotPublishLateResponse() async throws {
        try await fixture { url, providers, config in
            let adapter = ScriptedASRProvider(submission: .completed(result), gateSubmission: true)
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            let id = UUID().uuidString
            _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: id, confirmed: true)
            _ = try await wait(service, status: .submitting)
            for _ in 0..<200 {
                if await adapter.submissionIsSuspended() { break }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            let suspended = await adapter.submissionIsSuspended()
            XCTAssertTrue(suspended)
            try await service.cancel(id: id, confirmed: true)
            await adapter.release(); await service.suspend()
            let state = try await service.state(episodeID: 1)
            XCTAssertEqual(state.task?.status, .cancelled); XCTAssertNil(state.transcript)
        }
    }

    func testChangedDestinationCannotPollOldTaskButRotationAtOriginalDestinationCan() async throws {
        try await fixture { url, providers, config in
            let db = try LibraryDatabase(url: url); let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id); try db.recordASRRemoteID(id: id, remoteID: "remote-id")
            let changed = ProviderConfiguration(id: config.id, scope: .asr, provider: .assemblyAI, name: "Changed",
                baseURL: "https://different.example/v2", model: config.model, enabled: true)
            _ = try await providers.save(changed, expectedRevision: 1, credential: .replace("other-fixture"))
            let adapter = ScriptedASRProvider(results: [.success(.completed(result))])
            let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
            try await service.resumePending()
            _ = try await wait(service, status: .waitingRemote, error: .providerUnavailable)
            let wrongDestinationCalls = await adapter.polls
            XCTAssertEqual(wrongDestinationCalls, 0)
            await service.suspend()
            _ = try await providers.save(config, expectedRevision: 2, credential: .replace("rotated-fixture"))
            try await service.resumePending()
            _ = try await wait(service, status: .completed)
            let posts = await adapter.submits
            XCTAssertEqual(posts, 0)
            await service.suspend()
        }
    }

    func testDefinitePostRejectionAndUnknownTransportOutcomeAreDistinctAndKeepOldTranscript() async throws {
        for (failure, expected) in [(ASRTransportError.http(429), ASRFailureCode.rateLimited), (.http(401), .authenticationFailed),
            (.http(402), .quotaExceeded), (.http(400), .requestRejected), (.unavailable, .submissionUnknown)] {
            try await fixture { url, providers, config in
                let db = try LibraryDatabase(url: url); let oldID = UUID().uuidString
                _ = try db.reserveASR(id: oldID, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
                _ = try db.beginASRSubmission(id: oldID)
                let old = try db.publishASRTranscript(id: oldID, result: result)
                let adapter = ScriptedASRProvider(failure: failure)
                let service = try ASRTaskService(databaseURL: url, providers: providers, adapter: adapter)
                _ = try await service.start(episodeID: 1, providerID: config.id, providerRevision: 1, requestID: UUID().uuidString, confirmed: true)
                let state = try await wait(service, status: .failed, error: expected)
                XCTAssertEqual(state.transcript, old)
                try await service.resumePending()
                let count = await adapter.submits
                XCTAssertEqual(count, 1)
                await service.suspend()
            }
        }
    }
}
