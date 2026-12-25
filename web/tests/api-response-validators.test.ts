import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { validateAIProviderSettingsResponse, validateASRProviderSettingsResponse, validateAskResultResponse, validateEpisodeDetailResponse, validateEpisodeTranslationResponse, validateProcessingJobResponse, validateSummaryPreviewResponse } from "../lib/api-response-validators.ts";

const episodeDetail = {
  episode: { id: 7, podcast_id: 3, title: "Episode" },
  title: "Episode",
  media: { kind: "audio" },
  transcript_markdown: "## Transcript",
  sections: [],
  segments: [],
  sentences: [],
  insights: {},
  state: { starred: 0, completed: 0, queued: 0, play_position_seconds: 0 },
  highlights: [],
  clips: [],
  ai: { settings: { enabled: true, configured: true, providers: [] } },
  navigation: {},
  related: [],
  quality: {
    has_audio: true,
    can_stream: true,
    has_corrected: true,
    workspace_ready: true,
  },
};

test("accepts an EpisodeDetail response with its critical nested fields", () => {
  assert.equal(validateEpisodeDetailResponse<typeof episodeDetail>(episodeDetail).episode.id, 7);
});

test("rejects an EpisodeDetail response with an invalid media kind", () => {
  assert.throws(
    () => validateEpisodeDetailResponse({ ...episodeDetail, media: { kind: "file" } }),
    /media\.kind must be one of audio, youtube/,
  );
});

const processingJob = {
  job_id: "job-7",
  kind: "episode_processing",
  status: "RUNNING",
  stage: "transcribing",
  progress: 42,
};

test("accepts a ProcessingJob response", () => {
  assert.equal(validateProcessingJobResponse<typeof processingJob>(processingJob).progress, 42);
});

test("rejects a ProcessingJob response with an unknown status", () => {
  assert.throws(
    () => validateProcessingJobResponse({ ...processingJob, status: "UNKNOWN" }),
    /status must be one of/,
  );
});

test("accepts estimated reading-stage progress and rejects malformed fields", () => {
  const result = { ...processingJob, activity: "editing_content", progress_is_estimate: true,
    estimated_duration_seconds: 300, elapsed_seconds: 45, batch_index: 2, batch_count: 9,
    batch_completed: 1 };
  assert.deepEqual(validateProcessingJobResponse(result), result);
  for (const invalid of [
    { ...result, activity: "fake-stage" }, { ...result, progress_is_estimate: "true" },
    { ...result, batch_completed: "all" }, { ...result, elapsed_seconds: Infinity },
  ]) assert.throws(() => validateProcessingJobResponse(invalid), /must be/);
});

const aiProvider = {
  id: 2,
  provider_name: "OpenAI Compatible",
  base_url: "http://127.0.0.1:8317/v1",
  api_mode: "responses",
  model: "fixture-model",
  reasoning_effort: "default",
  enabled: true,
  is_active: true,
  has_api_key: true,
};

test("accepts AI provider settings", () => {
  assert.equal(validateAIProviderSettingsResponse<typeof aiProvider>(aiProvider).id, 2);
});

test("rejects AI provider settings without secret-presence metadata", () => {
  const invalid: Record<string, unknown> = { ...aiProvider };
  delete invalid.has_api_key;
  assert.throws(() => validateAIProviderSettingsResponse(invalid), /has_api_key must be a boolean/);
});

const asrProvider = {
  id: 4,
  provider_type: "assemblyai",
  display_name: "AssemblyAI",
  base_url: "https://api.assemblyai.com",
  selected_model: "universal-3-5-pro",
  enabled: true,
  adapter_status: "available",
  capabilities: ["speaker_diarization"],
  active_for_tasks: ["episode_processing"],
  credentials: [],
  ready_credential_count: 1,
};

test("accepts ASR provider settings", () => {
  assert.equal(validateASRProviderSettingsResponse<typeof asrProvider>(asrProvider).id, 4);
});

test("rejects ASR provider settings with a non-array credential list", () => {
  assert.throws(
    () => validateASRProviderSettingsResponse({ ...asrProvider, credentials: {} }),
    /credentials must be an array/,
  );
});

const askResult = {
  question: "What changed?",
  answer: "A grounded answer.",
  mode: "library",
  citations: [
    {
      episode_id: 7,
      episode_title: "Episode",
      podcast_title: "Podcast",
      start_seconds: 12,
      text: "Faithful evidence",
    },
  ],
};

test("accepts an Ask result with transcript citations", () => {
  assert.equal(validateAskResultResponse<typeof askResult>(askResult).citations.length, 1);
});

test("rejects an Ask result with an ungrounded citation shape", () => {
  assert.throws(
    () => validateAskResultResponse({ ...askResult, citations: [{ text: "missing scope" }] }),
    /citations\[0\]\.episode_id must be a finite number/,
  );
});

test("accepts guide episodes found only in Apple's directory, but not a transcript quote without an episode", () => {
  const appleOnly = { kind: "episode", episode_id: null, episode_title: "Sleep 101", podcast_title: "Sleep Lab",
    start_seconds: 0, text: "about sleep", source_layer: "shownotes", apple: { track_id: "a2", collection_id: "9", country: "cn" } };
  assert.equal(validateAskResultResponse<typeof askResult>({ ...askResult, citations: [appleOnly] }).citations.length, 1);
  assert.throws(
    () => validateAskResultResponse({ ...askResult, citations: [{ ...appleOnly, apple: null }] }),
    /citations\[0\]\.apple/,
  );
  assert.throws(
    () => validateAskResultResponse({ ...askResult, citations: [{ ...askResult.citations[0], episode_id: null }] }),
    /citations\[0\]\.episode_id must be a finite number/,
  );
});

const translation = {
  language_code: "en",
  language_label: "English",
  short_code: "EN",
  status: "SUCCEEDED",
  output: {
    language_code: "en",
    language_label: "English",
    summary: "Summary",
    takeaways: [],
    outline: [],
    mindmap: {},
    keywords: [],
    highlights: [],
    qa: [],
    transcript: [],
  },
};

test("accepts a completed EpisodeTranslation response", () => {
  assert.equal(validateEpisodeTranslationResponse<typeof translation>(translation).status, "SUCCEEDED");
});

test("rejects a completed EpisodeTranslation with a malformed output", () => {
  assert.throws(
    () => validateEpisodeTranslationResponse({ ...translation, output: { summary: "only" } }),
    /output\.language_code must be a string/,
  );
});

const summaryPreview = {
  task: "summary_preview",
  output: { summary: "Candidate summary." },
  summary_mode: "daily_digest",
  summary_candidate: true,
  summary_plan_run_id: "plan-1",
  summary_render_run_id: "render-1",
  prompt_versions: { plan: "plan-v6", render: "render-v6" },
  source_sha256: "a".repeat(64),
};

test("accepts a summary preview response with provenance", () => {
  assert.equal(
    validateSummaryPreviewResponse<typeof summaryPreview>(summaryPreview).output.summary,
    "Candidate summary.",
  );
});

test("rejects a summary preview response without a render run id", () => {
  const invalid = { ...summaryPreview, summary_render_run_id: undefined };
  assert.throws(
    () => validateSummaryPreviewResponse(invalid),
    /summary_render_run_id must be a string/,
  );
});
