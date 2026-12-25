export type ApiResponseValidator<T> = (value: unknown, context: string) => T;

type JsonRecord = Record<string, unknown>;

function invalid(context: string, path: string, expected: string): never {
  throw new Error(`Invalid API response from ${context}: ${path} must be ${expected}`);
}

function record(value: unknown, context: string, path: string): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return invalid(context, path, "an object");
  }
  return value as JsonRecord;
}

function array(value: unknown, context: string, path: string): unknown[] {
  if (!Array.isArray(value)) return invalid(context, path, "an array");
  return value;
}

function string(value: unknown, context: string, path: string): string {
  if (typeof value !== "string") return invalid(context, path, "a string");
  return value;
}

function finiteNumber(value: unknown, context: string, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return invalid(context, path, "a finite number");
  }
  return value;
}

function boolean(value: unknown, context: string, path: string): boolean {
  if (typeof value !== "boolean") return invalid(context, path, "a boolean");
  return value;
}

function oneOf(
  value: unknown,
  allowed: readonly string[],
  context: string,
  path: string,
): string {
  if (typeof value !== "string" || !allowed.includes(value)) {
    return invalid(context, path, `one of ${allowed.join(", ")}`);
  }
  return value;
}

function validateItems<T>(
  value: unknown,
  context: string,
  validator: ApiResponseValidator<T>,
): T[] {
  return array(value, context, "$response").map((item, index) =>
    validator(item, `${context}[${index}]`),
  );
}

const PROCESSING_STATUSES = ["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "STALE"];
const PROCESSING_STAGES = [
  "queued",
  "preparing_audio",
  "downloading_audio",
  "loading_model",
  "transcribing",
  "finalizing",
  "cleaning_transcript",
  "generating_knowledge",
  "completed",
  "failed",
];

export function validateEpisodeDetailResponse<T>(
  value: unknown,
  context = "EpisodeDetail",
): T {
  const root = record(value, context, "$response");
  const episode = record(root.episode, context, "episode");
  finiteNumber(episode.id, context, "episode.id");
  finiteNumber(episode.podcast_id, context, "episode.podcast_id");
  string(episode.title, context, "episode.title");
  string(root.title, context, "title");
  const media = record(root.media, context, "media");
  oneOf(media.kind, ["audio", "youtube"], context, "media.kind");
  string(root.transcript_markdown, context, "transcript_markdown");
  for (const field of [
    "sections",
    "segments",
    "sentences",
    "highlights",
    "clips",
    "related",
  ]) {
    array(root[field], context, field);
  }
  const state = record(root.state, context, "state");
  finiteNumber(state.starred, context, "state.starred");
  finiteNumber(state.completed, context, "state.completed");
  finiteNumber(state.queued, context, "state.queued");
  finiteNumber(state.play_position_seconds, context, "state.play_position_seconds");
  record(root.insights, context, "insights");
  const ai = record(root.ai, context, "ai");
  const settings = record(ai.settings, context, "ai.settings");
  boolean(settings.enabled, context, "ai.settings.enabled");
  boolean(settings.configured, context, "ai.settings.configured");
  array(settings.providers, context, "ai.settings.providers");
  record(root.navigation, context, "navigation");
  const quality = record(root.quality, context, "quality");
  for (const field of ["has_audio", "can_stream", "has_corrected", "workspace_ready"] as const) {
    boolean(quality[field], context, `quality.${field}`);
  }
  return value as T;
}

export function validateProcessingJobResponse<T>(
  value: unknown,
  context = "ProcessingJob",
): T {
  const root = record(value, context, "$response");
  string(root.job_id, context, "job_id");
  string(root.kind, context, "kind");
  oneOf(root.status, PROCESSING_STATUSES, context, "status");
  oneOf(root.stage, PROCESSING_STAGES, context, "stage");
  finiteNumber(root.progress, context, "progress");
  if (root.progress_is_estimate !== undefined) boolean(root.progress_is_estimate, context, "progress_is_estimate");
  if (root.activity !== undefined) oneOf(root.activity, [
    ...PROCESSING_STAGES, "planning_content", "drafting_content", "editing_content",
    "summarizing_content", "publishing_content",
  ], context, "activity");
  for (const field of ["estimated_duration_seconds", "elapsed_seconds", "batch_completed", "batch_index", "batch_count"]) {
    if (root[field] !== undefined && root[field] !== null) finiteNumber(root[field], context, field);
  }
  return value as T;
}

export function validateNullableProcessingJobResponse<T>(
  value: unknown,
  context = "ProcessingJob",
): T | null {
  return value === null ? null : validateProcessingJobResponse<T>(value, context);
}

export function validateAIProviderSettingsResponse<T>(
  value: unknown,
  context = "AIProviderSettings",
): T {
  const root = record(value, context, "$response");
  finiteNumber(root.id, context, "id");
  string(root.provider_name, context, "provider_name");
  string(root.base_url, context, "base_url");
  oneOf(root.api_mode, ["auto", "responses", "chat_completions"], context, "api_mode");
  string(root.model, context, "model");
  string(root.reasoning_effort, context, "reasoning_effort");
  boolean(root.enabled, context, "enabled");
  boolean(root.is_active, context, "is_active");
  boolean(root.has_api_key, context, "has_api_key");
  return value as T;
}

export function validateAIProviderSettingsList<T>(
  value: unknown,
  context = "AIProviderSettings",
): T[] {
  return validateItems(value, context, validateAIProviderSettingsResponse<T>);
}

export function validateSummaryPreviewResponse<T>(
  value: unknown,
  context = "SummaryPreview",
): T {
  const root = record(value, context, "$response");
  if (root.task !== "summary_preview") invalid(context, "task", "summary_preview");
  oneOf(
    root.summary_mode,
    ["feature_lead", "daily_digest", "single_thesis", "narrative_history", "english_interview"],
    context,
    "a supported summary mode",
  );
  boolean(root.summary_candidate, context, "summary_candidate");
  string(root.summary_plan_run_id, context, "summary_plan_run_id");
  string(root.summary_render_run_id, context, "summary_render_run_id");
  string(root.source_sha256, context, "source_sha256");
  const output = record(root.output, context, "output");
  string(output.summary, context, "output.summary");
  const versions = record(root.prompt_versions, context, "prompt_versions");
  string(versions.plan, context, "prompt_versions.plan");
  string(versions.render, context, "prompt_versions.render");
  return value as T;
}

export function validateASRProviderSettingsResponse<T>(
  value: unknown,
  context = "ASRProviderSettings",
): T {
  const root = record(value, context, "$response");
  finiteNumber(root.id, context, "id");
  oneOf(
    root.provider_type,
    ["elevenlabs", "deepinfra", "assemblyai", "tingwu", "local"],
    context,
    "provider_type",
  );
  string(root.display_name, context, "display_name");
  string(root.base_url, context, "base_url");
  string(root.selected_model, context, "selected_model");
  boolean(root.enabled, context, "enabled");
  oneOf(root.adapter_status, ["available", "planned"], context, "adapter_status");
  array(root.capabilities, context, "capabilities");
  array(root.active_for_tasks, context, "active_for_tasks");
  array(root.credentials, context, "credentials");
  finiteNumber(root.ready_credential_count, context, "ready_credential_count");
  return value as T;
}

export function validateASRProviderSettingsList<T>(
  value: unknown,
  context = "ASRProviderSettings",
): T[] {
  return validateItems(value, context, validateASRProviderSettingsResponse<T>);
}

export function validateAskResultResponse<T>(
  value: unknown,
  context = "AskResult",
): T {
  const root = record(value, context, "$response");
  string(root.question, context, "question");
  string(root.answer, context, "answer");
  string(root.mode, context, "mode");
  array(root.citations, context, "citations").forEach((item, index) => {
    const citation = record(item, context, `citations[${index}]`);
    // A podcast guide candidate found only in Apple's directory has no local episode yet.
    if (citation.kind === "episode" && citation.episode_id === null) {
      string(record(citation.apple, context, `citations[${index}].apple`).track_id, context, `citations[${index}].apple.track_id`);
    } else {
      finiteNumber(citation.episode_id, context, `citations[${index}].episode_id`);
    }
    string(citation.episode_title, context, `citations[${index}].episode_title`);
    string(citation.podcast_title, context, `citations[${index}].podcast_title`);
    finiteNumber(citation.start_seconds, context, `citations[${index}].start_seconds`);
    string(citation.text, context, `citations[${index}].text`);
  });
  return value as T;
}

function validateTranslationOutput(value: unknown, context: string): void {
  const output = record(value, context, "output");
  string(output.language_code, context, "output.language_code");
  string(output.language_label, context, "output.language_label");
  string(output.summary, context, "output.summary");
  for (const field of [
    "takeaways",
    "outline",
    "keywords",
    "highlights",
    "qa",
    "transcript",
  ]) {
    array(output[field], context, `output.${field}`);
  }
  record(output.mindmap, context, "output.mindmap");
}

export function validateEpisodeTranslationResponse<T>(
  value: unknown,
  context = "EpisodeTranslation",
): T {
  const root = record(value, context, "$response");
  string(root.language_code, context, "language_code");
  string(root.language_label, context, "language_label");
  string(root.short_code, context, "short_code");
  oneOf(root.status, ["MISSING", "RUNNING", "SUCCEEDED", "FAILED"], context, "status");
  if (root.needs_retry !== undefined) boolean(root.needs_retry, context, "needs_retry");
  if (root.output !== undefined && root.output !== null) {
    validateTranslationOutput(root.output, context);
  }
  return value as T;
}

export function validateEpisodeTranslationList<T>(
  value: unknown,
  context = "EpisodeTranslation",
): T[] {
  return validateItems(value, context, validateEpisodeTranslationResponse<T>);
}
