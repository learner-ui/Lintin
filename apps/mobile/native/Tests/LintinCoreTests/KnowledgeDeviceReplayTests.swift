import Foundation
import XCTest
@testable import LintinCore

/// Explicitly authorized live regression, on a backup only. No key in environment,
/// logs or SQLite; the endpoint/model/revision and successful checkpoints stay intact.
final class KnowledgeDeviceReplayTests: XCTestCase {
    func testAuthorizedDeviceSnapshot() async throws {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_DEVICE_REPLAY_DIRECTORY"] else {
            throw XCTSkip("Requires explicit paid-provider authorization and an isolated device backup")
        }
        let root = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        guard root.path.hasSuffix("/apps/mobile/build/qa/ai-log8-paid"),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("device-snapshot/library.sqlite3").path)
        else { throw ReplayError.invalidBackup }
        let credentialAccount = try String(contentsOf: root.appendingPathComponent("credential-account.txt"), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard credentialAccount.hasPrefix("provider-"), credentialAccount.count < 128,
              credentialAccount.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" })
        else { throw ReplayError.invalidBackup }
        let url = root.appendingPathComponent("replay.sqlite3")
        guard url.resolvingSymlinksInPath() == url,
              FileManager.default.fileExists(atPath: url.path) else { throw ReplayError.invalidBackup }
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        let record = try XCTUnwrap(db.providerRecords().first { $0.configuration.scope == .llm && $0.active })
        XCTAssertEqual(record.configuration.model, "gemini-3.8-flash-high")
        XCTAssertEqual(record.configuration.baseURL, "http://192.168.1.56:8319/v1")
        guard record.configuration.model == "gemini-3.8-flash-high",
              record.configuration.baseURL == "http://192.168.1.56:8319/v1" else { throw ReplayError.invalidBackup }
        let account = try XCTUnwrap(record.account)
        let secrets = ReplaySecrets(account: account, credentialAccount: credentialAccount)
        _ = try XCTUnwrap(secrets.read(account: account))
        let settings = try ProviderSettingsService(databaseURL: url, writer: writer, secrets: secrets)
        let service = try KnowledgeGenerationService(writer: writer, settings: settings)
        let capability = try XCTUnwrap(try db.activeResponsesCapability(providerID: record.configuration.id))
        let sourceBefore = try db.query("SELECT * FROM transcript_segments WHERE episode_id=2986 ORDER BY source_index")
        let assetBefore = try db.query("SELECT * FROM transcript_assets WHERE episode_id=2986")
        XCTAssertEqual(sourceBefore.count, 2267)
        guard sourceBefore.count == 2267 else { throw ReplayError.invalidBackup }
        let previous = try await service.state(episodeID: 2986)
        // Rerunning a successful replay verifies persistence instead of buying
        // a second generation. A fresh run needs a separately prepared backup.
        if previous.status == "COMPLETED", let bundleID = previous.bundleID {
            let content = try await service.content(episodeID: 2986, bundleID: bundleID)
            XCTAssertEqual(content, try String(contentsOf: root.appendingPathComponent("published-output.json"), encoding: .utf8))
            return
        }
        let requestID = UUID().uuidString
        let started = Date()
        // Keep a private diagnostic record before normal terminal cleanup clears failures.
        try db.execute("CREATE TABLE IF NOT EXISTS replay_validation(step TEXT,reason TEXT)")
        try db.execute("CREATE TRIGGER IF NOT EXISTS replay_validation_capture BEFORE UPDATE ON knowledge_steps WHEN OLD.safe_error LIKE 'INVALID_OUTPUT:%' AND NEW.safe_error IS NULL BEGIN INSERT INTO replay_validation VALUES(OLD.step_key,OLD.safe_error); END")
        let initial = try await service.start(episodeID: 2986, capabilityID: capability.id,
            requestID: requestID, confirmed: true,
            replacingUnknownTaskID: previous.status == "RESULT_UNKNOWN" ? previous.taskID : nil)
        try JSONEncoder().encode(initial).write(to: root.appendingPathComponent("initial-state.json"), options: .atomic)
        let monitor = Task {
            while !Task.isCancelled {
                if let state = try? await service.state(episodeID: 2986), let data = try? JSONEncoder().encode(state) {
                    try? data.write(to: root.appendingPathComponent("live-state.json"), options: .atomic)
                }
                do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
            }
        }
        await service.waitForCurrentWork()
        monitor.cancel()
        await monitor.value
        let state = try await service.state(episodeID: 2986)
        try JSONEncoder().encode(state).write(to: root.appendingPathComponent("final-state.json"), options: .atomic)
        print("DEVICE_REPLAY_RESULT", requestID, state.status, state.errorCode ?? "none", "seconds", Date().timeIntervalSince(started))
        print("DEVICE_REPLAY_STEPS", try db.query("SELECT step_key,status,safe_error FROM knowledge_steps WHERE attempt_id=? ORDER BY created_at,step_key", [requestID]))
        XCTAssertEqual(try db.query("SELECT * FROM transcript_segments WHERE episode_id=2986 ORDER BY source_index"), sourceBefore)
        XCTAssertEqual(try db.query("SELECT * FROM transcript_assets WHERE episode_id=2986"), assetBefore)
        XCTAssertEqual(state.status, "COMPLETED")
        if let bundleID = state.bundleID {
            let json = try await service.content(episodeID: 2986, bundleID: bundleID)
            try Data(json.utf8).write(to: root.appendingPathComponent("published-output.json"), options: .atomic)
            let reopened = try LibraryDatabase(url: url, writer: writer)
            XCTAssertEqual(try reopened.currentAIBundle(episodeID: 2986)?.envelope.json, json)
        }
    }
}

private enum ReplayError: Error { case invalidBackup, readOnly }

private struct ReplaySecrets: ProviderSecretStore {
    let account: String
    let credentialAccount: String
    func read(account requested: String) throws -> String? {
        guard requested == account else { return nil }
        // Existing Mac CPA credential, verified with GET /models at the exact
        // device destination. This adapter is restricted to this opt-in test.
        // Use the same Keychain CLI boundary as the existing Mac provider store;
        // a freshly linked XCTest binary has no personal Keychain ACL grant.
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        process.arguments = ["find-generic-password", "-s", "podcast-news-lab.ai-provider",
                             "-a", credentialAccount, "-w"]
        process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    func insert(_ secret: String, account: String) throws { throw ReplayError.readOnly }
    func remove(account: String) throws { throw ReplayError.readOnly }
}
