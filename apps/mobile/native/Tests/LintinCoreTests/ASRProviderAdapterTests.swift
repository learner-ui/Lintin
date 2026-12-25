import Foundation
import XCTest
@testable import LintinCore

private actor ScriptedASRHTTP: ASRHTTPTransport {
    var requests: [URLRequest] = []
    /// Streamed bodies must be read during the call: the adapter deletes its temporary multipart file afterwards.
    var bodies: [Data] = []
    var responses: [ASRHTTPResponse]
    init(_ responses: [ASRHTTPResponse]) { self.responses = responses }
    func send(_ request: URLRequest) throws -> ASRHTTPResponse {
        requests.append(request)
        bodies.append(request.httpBody ?? Self.drain(request.httpBodyStream))
        guard !responses.isEmpty else { throw ASRTransportError.unavailable }
        return responses.removeFirst()
    }
    private static func drain(_ stream: InputStream?) -> Data {
        guard let stream else { return Data() }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 65_536)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { return data }
            data.append(buffer, count: count)
        }
    }
}

final class ASRProviderAdapterTests: XCTestCase {
    private func task(_ kind: ProviderKind, remoteID: String? = nil, source: String = "https://audio.example/episode.mp3?token=fixture") -> ASRTask {
        ASRTask(id: UUID().uuidString, episodeID: 1,
            provider: ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: kind, name: "Fixture",
                baseURL: "https://asr.example/custom", model: "user-selected-model", enabled: true),
            providerRevision: 1, sourceURL: source, transcriptRevision: 0,
            status: remoteID == nil ? .submitting : .waitingRemote, remoteTaskID: remoteID, error: nil)
    }
    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../tests/fixtures/asr/\(name).json"))
    }

    func testAssemblySubmissionAndPollingUseConfiguredModelAndOriginalRemoteID() async throws {
        let raw = try fixture("assemblyai_universal_3_5_pro")
        let client = ScriptedASRHTTP([.init(data: Data("{\"id\":\"fixture-assemblyai-001\",\"status\":\"queued\"}".utf8), status: 200), .init(data: raw, status: 200)])
        let adapter = NativeASRProviderAdapter(transport: client)
        let source = task(.assemblyAI)
        guard case .remote(let id) = try await adapter.submit(task: source, credential: "fixture-key", audio: .remote(source.sourceURL)) else { return XCTFail("Expected remote task") }
        XCTAssertEqual(id, "fixture-assemblyai-001")
        guard case .completed(let result) = try await adapter.poll(task: task(.assemblyAI, remoteID: id), credential: "fixture-key") else { return XCTFail("Expected completed result") }
        XCTAssertEqual(result.rawResponse, raw)
        XCTAssertEqual(result.spans.first, .init(start: 0.2, end: 1.8, text: "欢迎来到星河电台。", speaker: "A"))
        let requests = await client.requests
        XCTAssertEqual(requests.map(\.httpMethod), ["POST", "GET"])
        XCTAssertEqual(requests[0].url?.absoluteString, "https://asr.example/custom/transcript")
        XCTAssertEqual(requests[1].url?.absoluteString, "https://asr.example/custom/transcript/fixture-assemblyai-001")
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "Authorization"), "fixture-key")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "xi-api-key"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: requests[0].httpBody!) as? [String: Any])
        XCTAssertEqual(body["audio_url"] as? String, source.sourceURL)
        XCTAssertEqual(body["speech_models"] as? [String], ["user-selected-model"])
        XCTAssertEqual(body["speaker_labels"] as? Bool, true)
        XCTAssertFalse(String(decoding: requests[0].httpBody!, as: UTF8.self).contains("fixture-key"))
    }

    func testElevenLabsUsesSourceURLAndKeepsTimedSpeakerTextWithoutAsyncClaim() async throws {
        let raw = try fixture("elevenlabs_scribe_v2_multispeaker")
        let client = ScriptedASRHTTP([.init(data: raw, status: 200)])
        let adapter = NativeASRProviderAdapter(transport: client)
        guard case .completed(let result) = try await adapter.submit(task: task(.elevenLabs), credential: "fixture-key", audio: .remote(task(.elevenLabs).sourceURL)) else { return XCTFail("Synchronous result required") }
        XCTAssertEqual(result.rawResponse, raw)
        XCTAssertEqual(result.spans.count, 2)
        XCTAssertEqual(result.spans[1], .init(start: 2.1, end: 4.92, text: "今天我们讨论月球种子实验。", speaker: "speaker_1"))
        let requests = await client.requests
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests[0].url?.absoluteString, "https://asr.example/custom/speech-to-text")
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "xi-api-key"), "fixture-key")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Authorization"))
        let body = String(decoding: requests[0].httpBody!, as: UTF8.self)
        XCTAssertTrue(body.contains("name=\"source_url\"\r\n\r\nhttps://audio.example/episode.mp3?token=fixture"))
        XCTAssertTrue(body.contains("name=\"webhook\"\r\n\r\nfalse"))
        XCTAssertFalse(body.contains("cloud_storage_url"))
        do { _ = try await adapter.poll(task: task(.elevenLabs, remoteID: "some-id"), credential: "fixture-key"); XCTFail("No query protocol implemented for synchronous response") }
        catch ASRTransportError.invalidResponse { }
    }

    func testHTTPRejectionAndInvalidResponseNeverTriggerAutomaticSecondPost() async throws {
        for status in [401, 429, 503] {
            let client = ScriptedASRHTTP([.init(data: Data("reflected secret and private URL".utf8), status: status)])
            do { _ = try await NativeASRProviderAdapter(transport: client).submit(task: task(.assemblyAI), credential: "fixture-key", audio: .remote(task(.assemblyAI).sourceURL)); XCTFail("HTTP error accepted") }
            catch ASRTransportError.http(let actual) { XCTAssertEqual(actual, status) }
            let requests = await client.requests
            XCTAssertEqual(requests.count, 1)
        }
        let client = ScriptedASRHTTP([.init(data: Data("{\"id\":\"different-id\",\"status\":\"processing\"}".utf8), status: 200)])
        do { _ = try await NativeASRProviderAdapter(transport: client).poll(task: task(.assemblyAI, remoteID: "original-id"), credential: "fixture-key"); XCTFail("Wrong task accepted") }
        catch ASRTransportError.invalidResponse { }
        do { _ = try await NativeASRProviderAdapter(transport: client).poll(task: task(.assemblyAI, remoteID: "../other?key=x"), credential: "fixture-key"); XCTFail("Unsafe path accepted") }
        catch ASRTransportError.invalidResponse { }
        let requests = await client.requests
        XCTAssertEqual(requests.count, 1)
    }

    /// An imported recording (no enclosure): ElevenLabs receives it as the multipart `file`, AssemblyAI through `/upload`
    /// and then `audio_url` (desktop `elevenlabs.py` / `assemblyai.py`). Bytes are streamed, never re-encoded.
    func testImportedRecordingIsUploadedLikeDesktop() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let audio = Data((0..<(3 << 20) + 17).map { UInt8($0 % 251) }) // Several copy chunks, not a chunk multiple.
        let fileURL = directory.appendingPathComponent("imported.audio")
        try audio.write(to: fileURL)
        let file = ASRAudioFile(url: fileURL, bytes: Int64(audio.count), fileName: "audio.m4a", mimeType: "audio/mp4")
        let imported = ASRTask.importedSourcePrefix + UUID().uuidString
        let leftovers = { try FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path).filter { $0.hasPrefix("lintin-asr-") } }

        let eleven = ScriptedASRHTTP([.init(data: try fixture("elevenlabs_scribe_v2_multispeaker"), status: 200)])
        guard case .completed(let result) = try await NativeASRProviderAdapter(transport: eleven)
            .submit(task: task(.elevenLabs, source: imported), credential: "fixture-key", audio: .file(file)) else { return XCTFail("Synchronous result required") }
        XCTAssertEqual(result.spans.count, 2)
        let sent = await eleven.requests, sentBodies = await eleven.bodies
        let request = try XCTUnwrap(sent.first), body = try XCTUnwrap(sentBodies.first)
        XCTAssertNil(request.httpBody)
        XCTAssertEqual(request.url?.absoluteString, "https://asr.example/custom/speech-to-text")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Length"), String(body.count))
        let boundary = try XCTUnwrap(request.value(forHTTPHeaderField: "Content-Type")?.components(separatedBy: "boundary=").last)
        XCTAssertTrue(body.starts(with: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"model_id\"\r\n\r\nuser-selected-model\r\n".utf8)))
        for field in ["name=\"diarize\"\r\n\r\ntrue", "name=\"timestamps_granularity\"\r\n\r\nword", "name=\"webhook\"\r\n\r\nfalse"] {
            XCTAssertNotNil(body.range(of: Data(field.utf8)), field)
        }
        XCTAssertNil(body.range(of: Data("source_url".utf8)), "a local recording has no URL to send")
        let part = try XCTUnwrap(body.range(of: Data("Content-Disposition: form-data; name=\"file\"; filename=\"audio.m4a\"\r\nContent-Type: audio/mp4\r\n\r\n".utf8)))
        XCTAssertEqual(body[part.upperBound..<(part.upperBound + audio.count)], audio)
        XCTAssertEqual(body[(part.upperBound + audio.count)...], Data("\r\n--\(boundary)--\r\n".utf8))
        XCTAssertEqual(try leftovers(), [], "the temporary multipart body is removed")

        let upload = "https://cdn.assemblyai.com/upload/fixture-upload"
        let assembly = ScriptedASRHTTP([.init(data: Data("{\"upload_url\":\"\(upload)\"}".utf8), status: 200),
                                        .init(data: Data("{\"id\":\"fixture-assemblyai-002\",\"status\":\"queued\"}".utf8), status: 200)])
        guard case .remote(let id) = try await NativeASRProviderAdapter(transport: assembly)
            .submit(task: task(.assemblyAI, source: imported), credential: "fixture-key", audio: .file(file)) else { return XCTFail("Expected remote task") }
        XCTAssertEqual(id, "fixture-assemblyai-002")
        let requests = await assembly.requests, bodies = await assembly.bodies
        XCTAssertEqual(requests.map { $0.url?.absoluteString }, ["https://asr.example/custom/upload", "https://asr.example/custom/transcript"])
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "Content-Type"), "application/octet-stream")
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "Content-Length"), String(audio.count))
        XCTAssertEqual(requests.map { $0.value(forHTTPHeaderField: "Authorization") }, ["fixture-key", "fixture-key"])
        XCTAssertEqual(bodies[0], audio)
        let submitted = try XCTUnwrap(JSONSerialization.jsonObject(with: bodies[1]) as? [String: Any])
        XCTAssertEqual(submitted["audio_url"] as? String, upload)
        XCTAssertEqual(submitted["speech_models"] as? [String], ["user-selected-model"])

        // An upload reply without an HTTPS URL is refused before any transcript request.
        let insecure = ScriptedASRHTTP([.init(data: Data("{\"upload_url\":\"http://cdn.example/x\"}".utf8), status: 200)])
        do { _ = try await NativeASRProviderAdapter(transport: insecure).submit(task: task(.assemblyAI, source: imported), credential: "fixture-key", audio: .file(file)); XCTFail("insecure upload URL") }
        catch ASRTransportError.invalidResponse { }
        let insecureRequests = await insecure.requests
        XCTAssertEqual(insecureRequests.count, 1)
        // A recording that changed after resolution is never sent truncated or grown; a URL must match the task snapshot.
        let changed = ScriptedASRHTTP([])
        let grown = ASRAudioFile(url: fileURL, bytes: Int64(audio.count - 1), fileName: "audio.m4a", mimeType: "audio/mp4")
        do { _ = try await NativeASRProviderAdapter(transport: changed).submit(task: task(.elevenLabs, source: imported), credential: "fixture-key", audio: .file(grown)); XCTFail("changed file") }
        catch LibraryDatabaseError.invalidInput { }
        do { _ = try await NativeASRProviderAdapter(transport: changed).submit(task: task(.elevenLabs), credential: "fixture-key", audio: .remote("https://audio.example/other.mp3")); XCTFail("URL swap") }
        catch ASRTransportError.invalidResponse { }
        let changedRequests = await changed.requests
        XCTAssertEqual(changedRequests.count, 0)
        XCTAssertEqual(try leftovers(), [])
    }

    func testParsersRejectMissingTimingAndNonEmptyUntimedText() throws {
        XCTAssertThrowsError(try ASRResponseParser.assemblyAI(Data("{\"status\":\"completed\",\"text\":\"lost text\",\"words\":[]}".utf8)))
        XCTAssertThrowsError(try ASRResponseParser.elevenLabs(Data("{\"text\":\"lost text\",\"words\":[]}".utf8)))
        XCTAssertThrowsError(try ASRResponseParser.elevenLabs(Data("{\"text\":\"x\",\"words\":[{\"text\":\"x\",\"type\":\"word\"}]}".utf8)))
        let spaced = Data("{\"text\":\"hello world\",\"words\":[{\"text\":\"hello\",\"start\":0,\"end\":1,\"type\":\"word\",\"speaker_id\":\"A\"},{\"text\":\" \",\"type\":\"spacing\"},{\"text\":\"world\",\"start\":1,\"end\":2,\"type\":\"word\",\"speaker_id\":\"A\"}]}".utf8)
        XCTAssertEqual(try ASRResponseParser.elevenLabs(spaced).spans.first?.text, "hello world")
        let silence = Data("{\"status\":\"completed\",\"text\":\"\",\"words\":[]}".utf8)
        XCTAssertTrue(try ASRResponseParser.assemblyAI(silence).spans.isEmpty)
    }
}
