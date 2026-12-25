import Foundation
import XCTest
@testable import LintinCore

/// Explicit opt-in only. The local test relay holds the selected Web credential
/// in memory; this test receives no key and never opens the personal library.
final class KnowledgeLiveRepairTests: XCTestCase {
    func testGeminiProductionPipeline() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_KNOWLEDGE_REPAIR_LIVE"] == "1" else {
            throw XCTSkip("Requires explicit real-provider authorization and the local test relay")
        }
        let f = try CapabilityFixture(model: "gemini-3.8-flash-high"); defer { f.clean() }
        var paragraphs = [
            "今天我们讨论社区图书馆如何改善服务。主持人先强调，借阅总量只能反映部分使用情况，不能单独代表图书馆对社区的价值。安静阅读、自习和参加活动的人，可能从来不借书。",
            "馆员介绍了一次为期四周的观察。工作日早上以退休居民为主，放学后学生增加，周末家庭读者更多。这是一个小规模观察，不能直接推广到其他城市。",
            "团队原先打算购买更多热门书。但访谈发现，部分老人看不清书架标签，学生需要稳定的插座，家长则希望儿童区和安静区分开。增加藏书无法解决所有这些问题。",
            "他们先调整了指示牌，把字号放大并增加颜色对比。志愿者陪同五位老人寻找指定书籍，记录完成时间和中途求助次数，而不是只询问对方是否满意。",
            "另一项实验是在阅览区增加可移动桌椅。工作人员每天记录拥挤时段和通道宽度，确保轮椅可以通过。活动结束后要恢复通道，不能为了多摆椅子挤占安全空间。",
            "主持人问延长开放时间是否有效。馆员说，需要先看真实需求和人员预算。他们只在周三试行晚关门一小时，观察晚间人数，再决定是否扩大。",
            "晚间试行的结果是，上班族到馆人数增加，但最后半小时人很少。团队计划调整为周三和周五各延长半小时，而不是每天统一延长一小时。这个决定仍需后续验证。",
            "接下来讨论数字服务。预约系统应当允许读者取消预约，并及时释放名额。如果只统计预约次数，忘记取消的人会让活动看起来很热门，实际到场人数却不高。",
            "为了减少这种误差，团队分别记录预约人数、实际到场人数和候补转正人数。三项指标一起看，才能判断是需求不足、提醒不到位，还是活动时间不合适。",
            "对于不会使用手机的读者，前台仍保留纸质登记。馆员强调，数字化是减少障碍的工具，而不是把没有智能手机的人挡在门外。两种渠道使用同一份名额表，防止重复预订。",
            "隐私方面，系统只收集联络所需的信息，不要求填写职业和收入。活动结束后按既定期限删除临时登记资料，公开统计只展示汇总人数。",
            "最后讨论经费。小馆无法同时实施所有改造，可以先选择成本低、影响面广的项目，例如指示牌、通道整理和预约取消功能。大型设备采购需要单独评估。",
            "评估时要记录变化前的基线、试行周期和外部因素。例如考试周会自然增加学生到馆人数，不能把全部增长都归功于新桌椅。",
            "失败的实验也应当留下记录。如果晚间活动参与不足，应分析时间、宣传和主题，而不是删掉数据只报告成功项目。这样下一轮改进才有依据。",
            "两位嘉宾总结，好的公共服务从观察实际障碍开始，再进行小规模验证。既要听到读者表达的需求，也要观察他们在真实使用中遇到的问题。",
            "节目最后提醒，这些经验来自一个社区馆，仍有样本和时间限制。其他图书馆可以借鉴观察与验证的方法，但应该根据自己的读者、空间和预算重新设计实验。"
        ]
        if ProcessInfo.processInfo.environment["LINTIN_KNOWLEDGE_REPAIR_FRAGMENTED"] == "1" {
            paragraphs = paragraphs.flatMap { paragraph in
                paragraph.split(separator: "。").map { String($0) + "。" } + ["嗯，是的。"]
            }
        }
        // Temporary fixture DB only. Capture local rejection reasons before the
        // normal terminal purge; never collect personal or provider credentials.
        try f.db.execute("CREATE TABLE fixture_validation_diagnostics(step TEXT,reason TEXT)")
        try f.db.execute("CREATE TRIGGER fixture_validation BEFORE UPDATE ON knowledge_steps WHEN OLD.safe_error LIKE 'INVALID_OUTPUT:%' AND NEW.safe_error IS NULL BEGIN INSERT INTO fixture_validation_diagnostics VALUES(OLD.step_key,OLD.safe_error); END")
        try f.db.execute("UPDATE episodes SET title='社区图书馆的服务改进实验',description='自编测试节目，无个人数据' WHERE id=1")
        let asr = try XCTUnwrap(f.db.providerRecords().first { $0.configuration.scope == .asr })
        let task = UUID().uuidString
        _ = try f.db.reserveASR(id: task, episodeID: 1, provider: asr.configuration, providerRevision: 1, confirmed: true)
        _ = try f.db.beginASRSubmission(id: task)
        _ = try f.db.publishASRTranscript(id: task, result: .init(rawResponse: Data("{}".utf8),
            spans: paragraphs.enumerated().map { .init(start: Double($0.offset * 30), end: Double($0.offset * 30 + 29), text: $0.element, speaker: "speaker_0") }, language: "zh"))
        let mode = ProviderAPIMode(rawValue: ProcessInfo.processInfo.environment["LINTIN_KNOWLEDGE_REPAIR_MODE"] ?? "chat_completions")!
        let configuration = ProviderConfiguration(id: f.profile.configuration.id, scope: .llm, provider: .openAICompatible,
            name: "Authorized temporary relay", baseURL: "http://127.0.0.1:18479/v1", model: "gemini-3.8-flash-high", enabled: true,
            apiMode: mode)
        try f.db.writeProvider(configuration, account: "llm-fixture-reference", revision: 2)
        _ = try await f.settings.activate(id: configuration.id, expectedRevision: 2)
        let capability = try XCTUnwrap(f.db.activeResponsesCapability(providerID: configuration.id))
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings)
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: UUID().uuidString, confirmed: true)
        await service.waitForCurrentWork()
        let state = try await service.state(episodeID: 1)
        print("LIVE_REPAIR_STEPS", try f.db.query("SELECT step_key,status,safe_error FROM knowledge_steps ORDER BY created_at"))
        print("LIVE_REPAIR_VALIDATION", try f.db.query("SELECT * FROM fixture_validation_diagnostics"))
        XCTAssertEqual(state.status, "COMPLETED")
        if let bundle = state.bundleID {
            let output = try await service.content(episodeID: 1, bundleID: bundle)
            let path = FileManager.default.temporaryDirectory.appendingPathComponent("lintin-round4-live-output.json")
            try Data(output.utf8).write(to: path)
            print("LIVE_REPAIR_OUTPUT", path.path)
        }
    }
}
