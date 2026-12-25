export const mindmapFixtureEpisode = {
  id: 918274,
  title: "Long-form podcast knowledge workflow",
};

const outline = [
  { title: "用户研究与长音频工作流中的真实痛点和阶段恢复", start_seconds: 12, preview: "访谈揭示长音频处理的核心痛点" },
  { title: "上传与转录", start_seconds: 126, preview: "分段上传和可恢复转录提高成功率" },
  { title: "知识生成", start_seconds: 318, preview: "摘要和导图按阶段生成并保留进度" },
  { title: "质量与恢复", start_seconds: 492, preview: "审计记录和幂等恢复保护原始证据" },
];

const mindmap = {
  name: "Long-form podcast knowledge workflow",
  children: [
    {
      name: "用户研究与长音频工作流中的真实痛点和阶段恢复",
      kind: "chapter", timestamp: 12,
      children: [
        { name: "访谈揭示核心痛点", children: ["长任务应提供可观察的阶段与恢复边界。"] },
        { name: "长音频等待需要透明进度", children: ["进度反馈覆盖持续等待过程。"] },
        { name: "用户需要分阶段看到结果", children: ["摘要和逐字稿分阶段交付。"] },
      ],
    },
    {
      name: "上传与转录",
      kind: "chapter", timestamp: 126,
      children: [
        { name: "分段上传降低传输失败", children: ["长音频拆成可恢复的上传批次。"] },
        { name: "断点恢复避免重复提交", children: ["恢复沿用已有第三方任务。"] },
        { name: "转录批次保留稳定时间戳", children: ["每个批次保留原音频时间。"] },
      ],
    },
    {
      name: "知识生成",
      kind: "chapter", timestamp: 318,
      children: [
        { name: "摘要先交付核心观点", children: ["知识生成先提供摘要。"] },
        { name: "思维导图投影证据层级", children: ["事实按主题组织为节点。"] },
        { name: "逐字稿继续保持原始事实", children: ["生成内容不覆盖原稿。"] },
      ],
    },
    {
      name: "质量与恢复",
      kind: "chapter", timestamp: 492,
      children: [
        { name: "运行审计记录输入指纹", children: ["审计保留输入和模型信息。"] },
        { name: "幂等恢复阻止重复计费", children: ["已提交任务不重复发送。"] },
        { name: "失败状态提供明确重试边界", children: ["区分可重试与结果未知状态。"] },
      ],
    },
  ],
};

const sentences = [
  { id: 1, start_seconds: 12, end_seconds: 24, text: "用户访谈揭示了长音频处理的核心痛点：几个小时的节目不能把上传、转录、摘要和知识生成压成一次不可观察的长任务，而应持续显示阶段、批次、恢复边界和已经安全保存的结果。", speaker: "Host", kind: "sentence", source: "transcript_corrected" },
  { id: 2, start_seconds: 42, end_seconds: 56, text: "等待期间需要透明而持续的进度反馈。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 3, start_seconds: 78, end_seconds: 94, text: "摘要和逐字稿可以分阶段交付。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 4, start_seconds: 126, end_seconds: 142, text: "分段上传能够降低长连接传输失败。", speaker: "Host", kind: "sentence", source: "transcript_corrected" },
  { id: 5, start_seconds: 174, end_seconds: 190, text: "断点恢复必须避免重复提交第三方任务。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 6, start_seconds: 226, end_seconds: 244, text: "每个转录批次都要保留稳定时间戳。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 7, start_seconds: 318, end_seconds: 334, text: "知识生成先交付摘要中的核心观点。", speaker: "Host", kind: "sentence", source: "transcript_corrected" },
  { id: 8, start_seconds: 366, end_seconds: 384, text: "思维导图将事实投影成可追溯的证据层级。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 9, start_seconds: 426, end_seconds: 442, text: "原始逐字稿不会被生成内容覆盖。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 10, start_seconds: 492, end_seconds: 508, text: "运行审计记录输入指纹和模型信息。", speaker: "Host", kind: "sentence", source: "transcript_corrected" },
  { id: 11, start_seconds: 548, end_seconds: 564, text: "幂等恢复能够阻止重复计费。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
  { id: 12, start_seconds: 604, end_seconds: 622, text: "失败状态必须提供明确的重试边界。", speaker: "Guest", kind: "sentence", source: "transcript_corrected" },
];

const relatedEpisodes = Array.from({ length: 3 }, (_, index) => ({
  id: mindmapFixtureEpisode.id + index + 1,
  title: `Related episode ${index + 1} for the Mindmap surface boundary`,
  podcast_title: "Architecture Lab",
  podcast_image_url: null,
  published_at: "2026-08-29T00:00:00Z",
  duration_seconds: 300 + index,
}));

const knowledge = {
  summary: "A transcript-grounded workflow for reliable long-form podcast processing.",
  takeaways: ["Upload in recoverable batches", "Publish knowledge artifacts incrementally"],
  outline,
  mindmap,
  keywords: [],
  highlights: [],
  qa: [],
};

export const mindmapFixtureDetail = {
  episode: {
    id: mindmapFixtureEpisode.id,
    podcast_id: 9182,
    title: mindmapFixtureEpisode.title,
    podcast_title: "Architecture Lab",
    podcast_author: "Local fixture",
    published_at: "2026-08-30T00:00:00Z",
    duration_seconds: 720,
    description: "A deterministic browser-only fixture for Mindmap interaction matrices.",
    description_html: "<p>A deterministic browser-only fixture for Mindmap interaction matrices.</p>",
    episode_url: null,
  },
  title: mindmapFixtureEpisode.title,
  media: { kind: "audio", source_url: null, youtube_video_id: null },
  transcript_markdown: sentences.map((sentence) => sentence.text).join("\n\n"),
  sections: outline.map((item) => ({ title: item.title, paragraphs: [item.preview] })),
  segments: sentences.map((sentence) => ({
    id: sentence.id,
    start_seconds: sentence.start_seconds,
    end_seconds: sentence.end_seconds,
    text: sentence.text,
    speaker: sentence.speaker,
  })),
  sentences,
  insights: {
    summary: knowledge.summary,
    outline,
    mindmap,
    keywords: [],
    top_takeaways: knowledge.takeaways,
  },
  state: {
    starred: 0,
    completed: 0,
    queued: 0,
    queue_position: null,
    list_name: null,
    play_position_seconds: 0,
  },
  highlights: [],
  clips: [],
  ai: {
    knowledge: {
      run_id: "mindmap-browser-fixture",
      provider: "fixture",
      model: "deterministic",
      api_mode: "fixture",
      reasoning_effort: "none",
      prompt_version: "mindmap-matrix-v1",
      input_sha256: "fixture-input-sha256",
      created_at: "2026-08-30T00:00:00Z",
      latency_ms: 0,
      output: knowledge,
    },
    review: null,
    cleanup: null,
    settings: { enabled: false, configured: false, active_provider_id: 0, providers: [] },
  },
  navigation: { previous: null, next: null },
  related: [],
  quality: {
    review_gate: "PASS",
    corrected_sha256: "fixture-corrected-sha256",
    has_audio: false,
    can_stream: false,
    audio_source: "missing",
    has_corrected: true,
    workspace_ready: true,
    human_gold: false,
    paid_api_used: false,
    ai_provider_used: false,
  },
};

export async function installMindmapFixtureRoutes(page) {
  const forbiddenRequests = [];
  const detailPath = `/api/episodes/${mindmapFixtureEpisode.id}`;
  const fulfillJson = (route, value) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(value),
  });

  await page.route((url) => url.pathname === detailPath, (route) => fulfillJson(route, mindmapFixtureDetail));
  await page.route((url) => url.pathname === `${detailPath}/related`, (route) => fulfillJson(route, relatedEpisodes));
  await page.route((url) => url.pathname === `${detailPath}/translations`, (route) => fulfillJson(route, []));
  await page.route((url) => url.pathname === `${detailPath}/speakers`, (route) => fulfillJson(route, { episode_id: mindmapFixtureEpisode.id, speakers: {} }));
  await page.route((url) => url.pathname === `${detailPath}/processing`, (route) => fulfillJson(route, null));
  await page.route((url) => url.pathname === "/api/episodes", (route) => fulfillJson(route, []));
  await page.route((url) => url.pathname === "/api/ai/providers", (route) => fulfillJson(route, []));
  await page.route((url) => url.pathname === "/api/lists", (route) => fulfillJson(route, []));
  await page.route("**/api/**", async (route) => {
    const method = route.request().method();
    if (method !== "GET" && method !== "HEAD") {
      forbiddenRequests.push(`${method} ${new URL(route.request().url()).pathname}`);
      await route.abort("blockedbyclient");
      return;
    }
    await route.fallback();
  });
  return forbiddenRequests;
}
