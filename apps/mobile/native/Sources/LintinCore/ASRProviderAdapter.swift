import Foundation

enum ASRSubmission: Sendable { case remote(String), completed(ASRTranscriptResult) }
enum ASRPollResult: Sendable { case waiting, failed, completed(ASRTranscriptResult) }

protocol ASRProviderAdapter: Sendable {
    func submit(task: ASRTask, credential: String, audio: ASRAudioInput) async throws -> ASRSubmission
    func poll(task: ASRTask, credential: String) async throws -> ASRPollResult
}

struct NativeASRProviderAdapter: ASRProviderAdapter {
    let transport: any ASRHTTPTransport
    init(transport: any ASRHTTPTransport = ASRHTTPClient()) { self.transport = transport }

    func submit(task: ASRTask, credential: String, audio: ASRAudioInput) async throws -> ASRSubmission {
        let config = try task.provider.validated()
        guard config.scope == .asr, config.enabled, !credential.isEmpty,
              task.sourceURL.utf8.count <= 16384,
              !task.sourceURL.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
            throw ASRTransportError.invalidResponse
        }
        if case .remote(let source) = audio {
            guard source == task.sourceURL else { throw ASRTransportError.invalidResponse }
            try LibraryDatabase.validateRemoteURL(source)
        }
        var request = try baseRequest(config, credential: credential)
        request.httpMethod = "POST"
        switch config.provider {
        case .assemblyAI:
            // https://www.assemblyai.com/docs/api-reference/transcripts/submit
            let audioURL: String
            switch audio {
            case .remote(let source):
                // AssemblyAI needs a direct media file; a YouTube watch page is never submitted to it.
                guard YouTubeMedia.videoID(fromStored: source) == nil else { throw ASRTransportError.invalidResponse }
                audioURL = source
            case .file(let file): audioURL = try await assemblyUpload(file, config: config, credential: credential)
            }
            request.url = request.url!.appendingPathComponent("transcript")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["audio_url": audioURL,
                "speech_models": [config.model], "speaker_labels": true, "language_detection": true])
            let response = try await checkedSend(request)
            let result = try decode(AssemblyResult.self, response)
            guard Self.validRemoteID(result.id), ["queued", "processing", "completed", "error"].contains(result.status) else {
                throw ASRTransportError.invalidResponse
            }
            return .remote(result.id)
        case .elevenLabs:
            // source_url supersedes deprecated cloud_storage_url; a local recording is sent as `file` (desktop).
            // No webhook server is required. https://elevenlabs.io/docs/api-reference/speech-to-text/convert
            request.url = request.url!.appendingPathComponent("speech-to-text")
            request.timeoutInterval = 1800
            let boundary = "Lintin-" + UUID().uuidString
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            var fields = [("model_id", config.model), ("diarize", "true"),
                          ("timestamps_granularity", "word"), ("tag_audio_events", "false"), ("webhook", "false")]
            switch audio {
            case .remote(let source):
                fields.insert(("source_url", source), at: 1)
                var body = ""
                for (name, value) in fields {
                    body += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n"
                }
                request.httpBody = Data((body + "--\(boundary)--\r\n").utf8)
                return .completed(try ASRResponseParser.elevenLabs(await checkedSend(request)))
            case .file(let file):
                let body = try ASRMultipartFile.write(boundary: boundary, fields: fields, file: file)
                defer { body.remove() }
                request.httpBodyStream = InputStream(url: body.url)
                request.setValue(String(body.length), forHTTPHeaderField: "Content-Length")
                return .completed(try ASRResponseParser.elevenLabs(await checkedSend(request)))
            }
        case .openAICompatible: throw ASRTransportError.invalidResponse
        }
    }

    /// AssemblyAI provider upload (desktop `_submit`): raw bytes to `/upload`, which returns a private HTTPS `upload_url`.
    /// https://www.assemblyai.com/docs/api-reference/files/upload
    private func assemblyUpload(_ file: ASRAudioFile, config: ProviderConfiguration, credential: String) async throws -> String {
        var upload = try baseRequest(config, credential: credential)
        upload.httpMethod = "POST"
        upload.url = upload.url!.appendingPathComponent("upload")
        upload.timeoutInterval = 1800
        upload.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        upload.setValue(String(file.bytes), forHTTPHeaderField: "Content-Length")
        upload.httpBodyStream = InputStream(url: file.url)
        let reply = try decode(AssemblyUpload.self, await checkedSend(upload))
        guard reply.upload_url.hasPrefix("https://"), (try? LibraryDatabase.validateRemoteURL(reply.upload_url)) != nil else {
            throw ASRTransportError.invalidResponse
        }
        return reply.upload_url
    }

    func poll(task: ASRTask, credential: String) async throws -> ASRPollResult {
        guard task.provider.provider == .assemblyAI, let remoteID = task.remoteTaskID, Self.validRemoteID(remoteID) else {
            throw ASRTransportError.invalidResponse
        }
        var request = try baseRequest(task.provider, credential: credential)
        request.url = request.url!.appendingPathComponent("transcript").appendingPathComponent(remoteID)
        let data = try await checkedSend(request)
        let result = try decode(AssemblyResult.self, data)
        guard result.id == remoteID else { throw ASRTransportError.invalidResponse }
        switch result.status {
        case "queued", "processing": return .waiting
        case "error": return .failed
        case "completed": return .completed(try ASRResponseParser.assemblyAI(data))
        default: throw ASRTransportError.invalidResponse
        }
    }

    private func baseRequest(_ config: ProviderConfiguration, credential: String) throws -> URLRequest {
        let checked = try config.validated()
        guard checked.scope == .asr, !credential.isEmpty,
              !credential.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let url = URL(string: checked.baseURL) else { throw ASRTransportError.invalidResponse }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(credential, forHTTPHeaderField: checked.provider == .assemblyAI ? "Authorization" : "xi-api-key")
        return request
    }

    private func checkedSend(_ request: URLRequest) async throws -> Data {
        let response = try await transport.send(request)
        guard (200..<300).contains(response.status) else { throw ASRTransportError.http(response.status) }
        return response.data
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw ASRTransportError.invalidResponse }
    }

    private struct AssemblyResult: Decodable { let id: String; let status: String }
    private struct AssemblyUpload: Decodable { let upload_url: String }
    private static func validRemoteID(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 512 && value.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }
    }
}
