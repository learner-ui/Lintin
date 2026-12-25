import CryptoKit
import Foundation

// Desktop `episodes/translation_service.py`: bounded, audited whole-episode translation of the knowledge
// bundle and the complete displayed transcript into one of five languages.

public enum EpisodeTranslationError: Error, Equatable {
    case confirmationRequired, invalidRequest, knowledgeRequired, transcriptRequired, tooLarge, running, modelUnavailable, incompleteMindmap
}

enum EpisodeTranslationLanguages {
    static let all: [(code: String, label: String, short: String)] = [
        ("en", "English", "EN"), ("zh-Hans", "简体中文", "简"), ("zh-Hant", "繁體中文", "繁"), ("ja", "日本語", "JP"), ("ko", "한국어", "KO"),
    ]
    static func find(_ code: String) -> (code: String, label: String, short: String)? { all.first { $0.code == code } }
}

extension LibraryDatabase {
    func migrateEpisodeTranslations() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS episode_translation_runs(
                id TEXT PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES episodes(id), language_code TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('RUNNING','SUCCEEDED','FAILED')),
                capability_id TEXT NOT NULL, provider_name TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL,
                knowledge_bundle_id TEXT NOT NULL, transcript_revision INTEGER NOT NULL, input_sha256 TEXT NOT NULL,
                sentence_count INTEGER NOT NULL, sent_character_count INTEGER NOT NULL,
                started_at REAL NOT NULL, finished_at REAL, latency_ms INTEGER, error_message TEXT, output_json TEXT
            )
            """)
        try execute("CREATE INDEX IF NOT EXISTS episode_translation_latest ON episode_translation_runs(episode_id,language_code,started_at)")
        try execute("CREATE UNIQUE INDEX IF NOT EXISTS episode_translation_one_running ON episode_translation_runs(episode_id,language_code) WHERE status='RUNNING'")
        try execute("PRAGMA user_version=33")
    }
}

/// Source-shaped output: missing translations must never be published as successful source fallbacks.
enum EpisodeTranslationOutput {
    static func text(_ value: Any?) -> String? { (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }

    static func fallback(_ value: Any?, _ source: PromptInputJSON?) -> String {
        if let candidate = text(value), !candidate.isEmpty { return candidate }
        guard let source else { return "" }
        switch source {
        case let .string(value): return value.trimmingCharacters(in: .whitespacesAndNewlines)
        case .null: return ""
        case let .bool(value): return value ? "True" : "False"
        case let .integer(value): return String(value)
        case let .number(value): return PromptInputJSON.pythonRepr(value)
        default: return source.isTruthy ? source.encoded() : ""
        }
    }

    static func items(_ value: PromptInputJSON?) -> [PromptInputJSON] {
        if case let .array(items)? = value { return items }
        return []
    }

    static func mindmap(_ source: PromptInputJSON, _ translated: Any?) -> Any {
        if case .string = source {
            let node = (translated as? [String: Any])?["name"] ?? translated
            return fallback(node, source)
        }
        guard case .object = source else { return source.encoded() }
        let sourceChildren = items(source["children"])
        var node = translated
        if let name = node as? String, sourceChildren.isEmpty { node = ["name": name, "children": []] }
        let object = node as? [String: Any] ?? [:]
        let children = object["children"] as? [Any] ?? []
        var result: [String: Any] = [
            "name": fallback(object["name"], source["name"]),
            "children": sourceChildren.enumerated().map { mindmap($0.element, $0.offset < children.count ? children[$0.offset] : nil) },
        ]
        switch source["timestamp"] {
        case let .integer(value)?: result["timestamp"] = value
        case let .number(value)?: result["timestamp"] = value
        default: break
        }
        if case let .string(kind)? = source["kind"], kind == "group" || kind == "chapter" { result["kind"] = kind }
        return result
    }

    static func validate(_ value: Any, source: PromptInputJSON, languageCode: String, languageLabel: String) throws -> [String: Any] {
        guard let output = value as? [String: Any] else { throw EpisodeTranslationError.invalidRequest }
        let knowledge = source["knowledge"] ?? .object([])
        let sourceTree = knowledge["mindmap"] ?? .object([("name", .string("")), ("children", .array([]))])
        let translatedTree = try output["mindmap_nodes"].map { try TranslationMindmap.project(sourceTree, labels: $0, language: languageCode) } ?? output["mindmap"]
        if !TranslationMindmap.complete(sourceTree, translatedTree, language: languageCode) {
            throw EpisodeTranslationError.incompleteMindmap
        }
        func required(_ value: Any?, _ source: PromptInputJSON?) throws -> String {
            let candidate = text(value) ?? ""
            guard fallback(nil, source).isEmpty || !candidate.isEmpty else { throw EpisodeTranslationError.invalidRequest }
            return candidate
        }
        func array(_ name: String, _ fields: [String]) throws -> [[String: String]] {
            let translated = output[name] as? [Any] ?? []
            let sourceItems = items(knowledge[name])
            guard translated.count == sourceItems.count else { throw EpisodeTranslationError.invalidRequest }
            return try sourceItems.enumerated().map { index, sourceItem in
                let item = index < translated.count ? translated[index] as? [String: Any] ?? [:] : [:]
                return try Dictionary(uniqueKeysWithValues: fields.map { field in
                    (field, try required(item[field], { if case .object = sourceItem { return sourceItem[field] }; return .string("") }()))
                })
            }
        }
        func strings(_ name: String) throws -> [String] {
            let translated = output[name] as? [Any] ?? []
            let sourceItems = items(knowledge[name])
            guard translated.count == sourceItems.count else { throw EpisodeTranslationError.invalidRequest }
            return try sourceItems.enumerated().map { try required(translated[$0.offset], $0.element) }
        }
        let sentences = items(source["transcript"])
        let translatedTranscript = output["transcript"] as? [[String: Any]] ?? []
        var byID: [String: [String: Any]] = [:]
        for item in translatedTranscript {
            guard let id = item["sentence_id"] as? String, byID[id] == nil else { throw EpisodeTranslationError.invalidRequest }
            byID[id] = item
        }
        let sourceIDs = sentences.compactMap { sentence -> String? in
            guard case let .string(id)? = sentence["sentence_id"] else { return nil }; return id
        }
        guard sourceIDs.count == sentences.count, Set(sourceIDs).count == sourceIDs.count,
              Set(sourceIDs) == Set(byID.keys) else { throw EpisodeTranslationError.invalidRequest }
        let transcript: [[String: String]] = try sentences.map { sentence in
            let id = fallback(nil, sentence["sentence_id"])
            let item = byID[id] ?? [:]
            return ["sentence_id": id, "text": try required(item["text"], sentence["text"])]
        }
        return [
            "language_code": languageCode, "language_label": languageLabel,
            "summary": try required(output["summary"], knowledge["summary"]),
            "takeaways": try strings("takeaways"), "outline": try array("outline", ["title", "preview"]),
            "mindmap": mindmap(sourceTree, translatedTree),
            "keywords": try array("keywords", ["keyword", "explanation"]), "highlights": try array("highlights", ["text", "reason"]),
            "qa": try array("qa", ["question", "answer"]), "transcript": transcript,
        ]
    }
}

public actor EpisodeTranslationService {
    static let interrupted = "翻译在 App 退出时中断，请重新发起。"
    static let expired = "Translation lease expired before completion"
    static let failed = "整集翻译未完成，请检查模型设置后重试。"
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: (any ProviderHTTPTransport)?
    private let catalog: ProductionPromptCatalog
    private let clock: @Sendable () -> Double

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService) throws {
        try self.init(writer: writer, settings: settings, transport: nil)
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, transport: (any ProviderHTTPTransport)?,
         clock: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 }) throws {
        self.writer = writer; self.settings = settings; self.transport = transport; self.clock = clock
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        // A new process cannot still be translating: expose the unknown outcome, never resubmit it.
        try database.execute("UPDATE episode_translation_runs SET status='FAILED',error_message=?,finished_at=? WHERE status='RUNNING'",
                             [Self.interrupted, String(clock())])
    }

    struct Source { let payload: PromptInputJSON; let json: String; let bundleID: String; let revision: Int; let sentences: Int }

    /// Knowledge bundle + every non-empty displayed sentence (IDs are the Reader's segment indices).
    func source(episodeID: Int) throws -> Source {
        var result: Source!
        try database.transaction {
            guard let episode = try database.episode(id: episodeID) else { throw EpisodeTranslationError.invalidRequest }
            guard let bundle = try database.currentAIBundle(episodeID: episodeID) else { throw EpisodeTranslationError.knowledgeRequired }
            guard let summary = try database.displayTranscript(episodeID: episodeID) else { throw EpisodeTranslationError.transcriptRequired }
            var segments: [TranscriptSegment] = []
            while true {
                let page = try database.readingTranscriptSegments(episodeID: episodeID, taskID: summary.taskID,
                    projectionID: summary.projectionID, offset: segments.count, limit: 100)
                segments += page
                if page.count < 100 { break }
            }
            let sentences: [PromptInputJSON] = segments.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.map {
                .object([("sentence_id", .string(String($0.index))), ("start_seconds", .number($0.start)),
                         ("speaker", $0.speaker.map(PromptInputJSON.string) ?? .null), ("text", .string($0.text))])
            }
            guard !sentences.isEmpty else { throw EpisodeTranslationError.transcriptRequired }
            let knowledge = try PromptInputJSON.parse(bundle.envelope.json)
            func pick(_ key: String, _ fallback: PromptInputJSON) -> PromptInputJSON {
                guard let value = knowledge[key], value.isTruthy else { return fallback }
                return value
            }
            let payload = PromptInputJSON.object([
                ("episode", .object([("title", .string(episode.title)), ("podcast_title", .string(episode.podcastTitle))])),
                ("knowledge", .object([
                    ("summary", pick("summary", .string(""))), ("takeaways", pick("takeaways", .array([]))),
                    ("outline", pick("outline", .array([]))),
                    ("mindmap", pick("mindmap", .object([("name", .string(episode.title)), ("children", .array([]))]))),
                    ("keywords", pick("keywords", .array([]))), ("highlights", pick("highlights", .array([]))), ("qa", pick("qa", .array([]))),
                ])),
                ("transcript", .array(sentences)),
            ])
            let json = payload.encoded(compact: true)
            // Desktop bounds the single whole-context request instead of sending context-free fragments.
            guard json.unicodeScalars.count <= 160_000 else { throw EpisodeTranslationError.tooLarge }
            result = Source(payload: payload, json: json, bundleID: bundle.attempt.id, revision: summary.revision, sentences: sentences.count)
        }
        return result
    }

    /// Latest run per language; a run of an older bundle or transcript is not shown as this episode's translation.
    public func list(episodeID: Int) throws -> [[String: Any]] {
        guard episodeID > 0 else { throw EpisodeTranslationError.invalidRequest }
        try database.execute("UPDATE episode_translation_runs SET status='FAILED',finished_at=?,error_message=? WHERE episode_id=? AND status='RUNNING' AND started_at<?",
                             [String(clock()), Self.expired, String(episodeID), String(clock() - 600)])
        let current = try? source(episodeID: episodeID)
        return try EpisodeTranslationLanguages.all.map { language in
            var item: [String: Any] = ["language_code": language.code, "language_label": language.label, "short_code": language.short, "status": "MISSING"]
            guard let row = try database.query("""
                SELECT id,status,provider_name,model,prompt_version,started_at,latency_ms,error_message,output_json,knowledge_bundle_id,transcript_revision,input_sha256
                FROM episode_translation_runs WHERE episode_id=? AND language_code=? ORDER BY started_at DESC LIMIT 1
                """, [String(episodeID), language.code]).first, let status = row[1] else { return item }
            let fresh = row[9] == current?.bundleID && row[10].flatMap(Int.init) == current?.revision
            if status == "SUCCEEDED" && !fresh { return item }
            item["status"] = status
            item["run_id"] = row[0]; item["provider"] = row[2]; item["model"] = row[3]; item["prompt_version"] = row[4]
            item["created_at"] = row[5].flatMap(Double.init).map { LibraryDatabase.discoveryTimestamp($0) }
            item["latency_ms"] = row[6].flatMap(Int.init) ?? NSNull()
            item["error_message"] = row[7] ?? NSNull()
            if status == "SUCCEEDED", let data = row[8]?.data(using: .utf8), var output = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let fingerprint = current.map { SHA256.hash(data: Data($0.json.utf8)).map { String(format: "%02x", $0) }.joined() }
                let staleTranscript = row[11] != fingerprint
                if staleTranscript {
                    // Preserve the saved translation and knowledge translations,
                    // but never attach old sentence IDs to a rebuilt word timeline.
                    output["transcript"] = [] as [Any]
                    item["error_message"] = "逐字稿分句已更新，请重新翻译以匹配新的时间段。"
                }
                item["output"] = output
                if let tree = current?.payload["knowledge"]?["mindmap"] {
                    item["needs_retry"] = staleTranscript || !TranslationMindmap.complete(tree, output["mindmap"], language: language.code)
                }
            }
            return item
        }
    }

    /// One confirmed request through a registered, active model. Waits for the result, like desktop `translate`.
    public func translate(episodeID: Int, languageCode: String, capabilityID: String, requestID: String, confirmed: Bool) async throws -> [String: Any] {
        guard confirmed else { throw EpisodeTranslationError.confirmationRequired }
        guard let language = EpisodeTranslationLanguages.find(languageCode), let id = UUID(uuidString: requestID)?.uuidString,
              await settings.usesWriter(writer) else { throw EpisodeTranslationError.invalidRequest }
        let capability: ResponsesKnowledgeCapability
        do { capability = try database.requireActiveResponsesCapability(id: capabilityID).capability }
        catch is KnowledgeCapabilityError { throw EpisodeTranslationError.modelUnavailable }
        let source = try source(episodeID: episodeID)
        let prompt = try catalog.prompt("episode.translate")
        let nodes = TranslationMindmap.nodes(source.payload["knowledge"]?["mindmap"] ?? .object([]))
        let nodeJSON = String(decoding: try JSONSerialization.data(withJSONObject: nodes, options: [.sortedKeys]), as: UTF8.self)
        let rendered = try prompt.render(["language_code": language.code, "language_label": language.label, "source_payload_json": source.json, "mindmap_nodes_json": nodeJSON])
        let limits = capability.limits
        let request = try KnowledgeStageRequest(profile: .init(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true),
            prompt: rendered, maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 8 * 1024 * 1024, responseFormat: .jsonObject)
        let started = clock()
        let digest = SHA256.hash(data: Data(source.json.utf8)).map { String(format: "%02x", $0) }.joined()
        do {
            try database.execute("""
                INSERT INTO episode_translation_runs(id,episode_id,language_code,status,capability_id,provider_name,model,prompt_version,
                    knowledge_bundle_id,transcript_revision,input_sha256,sentence_count,sent_character_count,started_at)
                VALUES(?,?,?,'RUNNING',?,?,?,?,?,?,?,?,?,?)
                """, [id, String(episodeID), language.code, capabilityID, limits.provider.name, limits.provider.model, prompt.version,
                      source.bundleID, String(source.revision), digest, String(source.sentences), String(source.json.unicodeScalars.count), String(started)])
        } catch { throw EpisodeTranslationError.running }
        var incompleteMindmap = false
        do {
            let port = try KnowledgePorts.make(capability: capability, settings: settings, transport: transport)
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 4 * 1024 * 1024) { _ in
                _ = try self.database.requireActiveResponsesCapability(id: capabilityID)
            }
            let output = try await executor.run(request) { value in
                do {
                    return try EpisodeTranslationOutput.validate(value, source: source.payload, languageCode: language.code, languageLabel: language.label)
                } catch EpisodeTranslationError.incompleteMindmap {
                    incompleteMindmap = true
                    throw EpisodeTranslationError.incompleteMindmap
                }
            }
            let json = String(decoding: try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), as: UTF8.self)
            try database.execute("UPDATE episode_translation_runs SET status='SUCCEEDED',finished_at=?,latency_ms=?,output_json=? WHERE id=?",
                                 [String(clock()), String(Int((clock() - started) * 1000)), json, id])
        } catch {
            // Provider details stay out of stored content; the failed status is the recovery surface.
            try? database.execute("UPDATE episode_translation_runs SET status='FAILED',finished_at=?,latency_ms=?,error_message=? WHERE id=?",
                                  [String(clock()), String(Int((clock() - started) * 1000)),
                                   incompleteMindmap ? "模型返回的导图译文不完整，请重新翻译。原有内容仍保留。" : Self.failed, id])
        }
        return try list(episodeID: episodeID).first { $0["language_code"] as? String == language.code } ?? [:]
    }
}
