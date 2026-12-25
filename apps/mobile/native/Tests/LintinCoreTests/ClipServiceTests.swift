import AVFoundation
import XCTest
@testable import LintinCore

/// Test media only: a generated, decodable AAC tone so every cut is verified by real decoding.
/// It is never product content and never stands in for an episode.
func writeTestTone(seconds: Double, to url: URL) throws {
    let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100,
                                   AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64_000]
    let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let frames = AVAudioFrameCount(seconds * 44_100)
    let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames))
    buffer.frameLength = frames
    let samples = try XCTUnwrap(buffer.floatChannelData)[0]
    for index in 0..<Int(frames) { samples[index] = 0.2 * sinf(2 * .pi * 440 * Float(index) / 44_100) }
    try file.write(from: buffer)
}

/// Writes the whole source instead of the requested range: the service must refuse to publish it.
private struct WholeFileExporter: ClipMediaExporting {
    func duration(of url: URL) async throws -> Double { try await AVFoundationClipExporter().duration(of: url) }
    func export(source: URL, start: Double, end: Double, to destination: URL) async throws {
        try FileManager.default.copyItem(at: source, to: destination)
    }
}

private struct FailingExporter: ClipMediaExporting {
    func duration(of url: URL) async throws -> Double { try await AVFoundationClipExporter().duration(of: url) }
    func export(source: URL, start: Double, end: Double, to destination: URL) async throws {
        try Data("partial".utf8).write(to: destination)
        throw CocoaError(.fileWriteUnknown)
    }
}

final class ClipServiceTests: XCTestCase {
    private var root: URL!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    private var databaseURL: URL { root.appendingPathComponent("library.sqlite3") }
    private var clipsRoot: URL { root.appendingPathComponent("clips") }

    private func importedEpisode(seconds: Double = 12) async throws -> Int {
        let tone = root.appendingPathComponent("tone.m4a")
        try writeTestTone(seconds: seconds, to: tone)
        return try await AudioImportService(databaseURL: databaseURL).importAudio(from: tone, title: "测试音频")
    }
    private func service(_ exporter: (any ClipMediaExporting)? = nil) throws -> ClipService {
        let writer = try NativeDatabaseWriter(url: databaseURL)
        return try exporter.map { try ClipService(writer: writer, exporter: $0) } ?? ClipService(writer: writer)
    }
    private func managedFiles() throws -> [String] {
        let pending = root.appendingPathComponent("pending/clips")
        return try [clipsRoot, pending].flatMap { url in
            FileManager.default.fileExists(atPath: url.path) ? try FileManager.default.contentsOfDirectory(atPath: url.path) : []
        }
    }

    func testCutPublishesOnlyTheVerifiedRangeAndIsIdempotentPerRequest() async throws {
        let episode = try await importedEpisode()
        let clips = try service()
        let request = UUID().uuidString.lowercased()
        let clip = try await clips.create(requestID: request, episodeID: episode, start: 2, end: 5.5, title: " 片段 ")
        XCTAssertEqual(clip.title, "片段"); XCTAssertEqual(clip.status, "SUCCEEDED")
        XCTAssertEqual(clip.start_seconds, 2); XCTAssertEqual(clip.end_seconds, 5.5)
        XCTAssertEqual(clip.duration_seconds, 3.5, accuracy: 0.25)
        XCTAssertGreaterThan(clip.byte_count, 0)
        let file = try await clips.audioURL(id: clip.id)
        XCTAssertEqual(file.deletingLastPathComponent().standardizedFileURL, clipsRoot.standardizedFileURL)
        let decoded = try await AVURLAsset(url: file).load(.duration).seconds
        XCTAssertEqual(decoded, 3.5, accuracy: 0.25, "the file holds the range, not the 12-second source")
        let again = try await clips.create(requestID: request, episodeID: episode, start: 2, end: 5.5, title: "再次")
        XCTAssertEqual(again.id, clip.id)
        do { _ = try await clips.create(requestID: request, episodeID: episode, start: 1, end: 5.5, title: "冲突"); XCTFail("conflict") }
        catch { XCTAssertEqual(error as? ClipError, .requestConflict) }
        let listed = try await clips.list()
        XCTAssertEqual(listed.map(\.id), [clip.id])
        XCTAssertEqual(listed[0].episode_title, "测试音频")
        let awaited1 = try await clips.episodeClips(episodeID: episode).map(\.id)
        XCTAssertEqual(awaited1, [clip.id])
        XCTAssertEqual(try managedFiles(), [clip.id + ".m4a"])
        let detail = try await clips.detail(id: clip.id)
        XCTAssertEqual(detail.sentences, []); XCTAssertEqual(detail.source_layer, "raw")
    }

    func testInvalidRangesMissingAudioAndOutOfSourceRequestsCreateNothing() async throws {
        let episode = try await importedEpisode(seconds: 6)
        let clips = try service()
        for (start, end) in [(3.0, 3.0), (4.0, 2.0), (-1.0, 2.0), (0.0, 601.0), (Double.nan, 2.0)] {
            do { _ = try await clips.create(requestID: nil, episodeID: episode, start: start, end: end, title: "无效"); XCTFail("\(start)-\(end)") }
            catch { XCTAssertEqual(error as? ClipError, .invalidRange) }
        }
        for (start, end) in [(6.5, 7.0), (5.0, 6.2)] {
            do { _ = try await clips.create(requestID: nil, episodeID: episode, start: start, end: end, title: "越界"); XCTFail("\(start)-\(end)") }
            catch { XCTAssertEqual(error as? ClipError, .outsideAudio) }
        }
        let db = try LibraryDatabase(url: databaseURL)
        let remote = try db.saveFeed(feedURL: "https://example.test/feed", title: "远程", episodes: [
            .init(guid: "a", title: "未下载", audioURL: "https://example.test/a.mp3")], refreshedAt: 1)
        let remoteEpisode = try XCTUnwrap(db.podcastEpisodes(id: remote, offset: 0, limit: 1, oldestFirst: false).first).id
        do { _ = try await clips.create(requestID: nil, episodeID: remoteEpisode, start: 0, end: 2, title: "远程"); XCTFail("audio") }
        catch { XCTAssertEqual(error as? ClipError, .audioUnavailable, "streaming-only episodes need explicit local audio first") }
        let awaited2 = try await clips.list()
        XCTAssertEqual(awaited2, [])
        XCTAssertEqual(try managedFiles(), [])
        XCTAssertEqual(try db.query("SELECT count(*) FROM clip_file_operations"), [["0"]])
    }

    func testRejectedOrFailedExportsLeaveNoRecordFileOrIntent() async throws {
        let episode = try await importedEpisode()
        for exporter in [WholeFileExporter() as any ClipMediaExporting, FailingExporter()] {
            let clips = try service(exporter)
            do { _ = try await clips.create(requestID: UUID().uuidString, episodeID: episode, start: 1, end: 3, title: "失败"); XCTFail("must fail") }
            catch { XCTAssertEqual(error as? ClipError, .exportFailed) }
            let awaited3 = try await clips.list()
            XCTAssertEqual(awaited3, [])
            XCTAssertEqual(try managedFiles(), [])
        }
        XCTAssertEqual(try LibraryDatabase(url: databaseURL).query("SELECT count(*) FROM clip_file_operations"), [["0"]])
    }

    func testLaunchReconciliationRollsBackInterruptedPublishAndFinishesRemoval() async throws {
        let episode = try await importedEpisode()
        let kept = try await service().create(requestID: nil, episodeID: episode, start: 0, end: 2, title: "保留")
        let db = try LibraryDatabase(url: databaseURL)
        let interrupted = String(repeating: "a", count: 32), strayStage = String(repeating: "b", count: 32)
        try db.recordClipOperation(clipID: interrupted, kind: "publish")
        try Data("moved".utf8).write(to: clipsRoot.appendingPathComponent(interrupted + ".m4a"))
        try Data("staged".utf8).write(to: root.appendingPathComponent("pending/clips/\(strayStage).m4a"))
        let removed = try await service().create(requestID: nil, episodeID: episode, start: 2, end: 4, title: "删除中")
        _ = try db.beginClipRemoval(id: removed.id)
        let clips = try service()
        XCTAssertEqual(try managedFiles(), [kept.id + ".m4a"])
        XCTAssertEqual(try db.query("SELECT count(*) FROM clip_file_operations"), [["0"]])
        let awaited4 = try await clips.list().map(\.id)
        XCTAssertEqual(awaited4, [kept.id])
        let awaited5 = try await clips.audioURL(id: kept.id).lastPathComponent
        XCTAssertEqual(awaited5, kept.id + ".m4a")
    }

    func testDeleteAndListMembershipKeepEpisodeAudioAndFollowListKinds() async throws {
        let episode = try await importedEpisode()
        let clips = try service()
        let clip = try await clips.create(requestID: nil, episodeID: episode, start: 1, end: 2.5, title: "成员")
        let db = try LibraryDatabase(url: databaseURL)
        let first = try db.createSavedList(name: "片段甲", kind: .clips)
        let second = try db.createSavedList(name: "片段乙", kind: .clips)
        let episodesOnly = try db.createSavedList(name: "单集", kind: .episodes)
        let awaited6 = try await clips.move(id: clip.id, listID: first.id).clipIDs
        XCTAssertEqual(awaited6, [clip.id])
        let awaited7 = try await clips.move(id: clip.id, listID: second.id).clipIDs
        XCTAssertEqual(awaited7, [clip.id])
        XCTAssertEqual(try db.savedList(id: first.id).clipIDs, [], "one list per Clip: moving replaces membership")
        let awaited8 = try await clips.list().first?.list_name
        XCTAssertEqual(awaited8, "片段乙")
        do { _ = try await clips.move(id: clip.id, listID: episodesOnly.id); XCTFail("kind") }
        catch { XCTAssertEqual(error as? SavedListError, .kindMismatch) }
        try await clips.removeFromList(id: clip.id)
        let awaited9 = try await clips.list().first?.list_id
        XCTAssertNil(awaited9)
        _ = try await clips.move(id: clip.id, listID: second.id)
        try await clips.delete(id: clip.id)
        XCTAssertEqual(try db.savedList(id: second.id).clipIDs, [])
        XCTAssertEqual(try managedFiles(), [])
        XCTAssertNotNil(try db.episode(id: episode), "deleting a Clip keeps the episode")
        XCTAssertNotNil(try db.availableLocalAudio(episodeID: episode), "and its source audio")
        do { try await clips.delete(id: clip.id); XCTFail("gone") } catch { XCTAssertEqual(error as? ClipError, .notFound) }
        do { _ = try await clips.detail(id: "../../etc/passwd"); XCTFail("path") } catch { XCTAssertEqual(error as? ClipError, .notFound) }
    }

    func testDetailAndExcerptUseOnlySourceUnitsInsideTheRange() async throws {
        let episode = try await importedEpisode()
        let clips = try service()
        let clip = try await clips.create(requestID: nil, episodeID: episode, start: 2, end: 6, title: "摘录")
        let db = try LibraryDatabase(url: databaseURL)
        try db.execute("PRAGMA foreign_keys=OFF")
        try db.execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,created_at) VALUES(?,'task',1,'{}','x',1)", [String(episode)])
        for (index, segment) in [(0.0, 1.9, "之前"), (1.5, 3.0, "开头 跨越"), (3.0, 5.0, "中间 ，内容"), (6.0, 8.0, "之后")].enumerated() {
            try db.execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text,speaker) VALUES(?,?,?,?,?,?)",
                           [String(episode), String(index), String(segment.0), String(segment.1), segment.2, "A"])
        }
        try db.execute("PRAGMA foreign_keys=ON")
        let detail = try await clips.detail(id: clip.id)
        XCTAssertEqual(detail.sentences.map(\.id), [1, 2])
        XCTAssertEqual(detail.sentences.first?.speaker, "A")
        let awaited10 = try await clips.list().first?.excerpt
        XCTAssertEqual(awaited10, "开头跨越中间，内容")
    }
}
