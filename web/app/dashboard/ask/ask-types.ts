export type Citation = {
  chunk_id?: number;
  episode_id: number;
  episode_title: string;
  podcast_title: string;
  podcast_image_url?: string | null;
  start_seconds: number;
  end_seconds?: number | null;
  text: string;
  speaker?: string | null;
  source_layer?: "raw" | "corrected" | "readable";
};

/** An episode the podcast guide found by its title and show notes (2026-10-28), not a quote. */
export type GuideEpisode = {
  kind: "episode";
  episode_id: number | null;
  episode_title: string;
  podcast_title: string;
  podcast_image_url?: string | null;
  published_at?: string | null;
  start_seconds: number;
  end_seconds?: number | null;
  text: string;
  source_layer: "shownotes";
  apple: { track_id: string; collection_id: string; country: string } | null;
};

/** Library Ask sources: transcript quotes, or the guide's candidate episodes. */
export type AskSource = Citation | GuideEpisode;

export function isGuideEpisode(source: AskSource): source is GuideEpisode {
  return "kind" in source && source.kind === "episode";
}

/** Answers from the podcast guide (live modes, or a replayed run's prompt version). */
export function isGuideAnswer(mode: string | null | undefined, promptVersion?: string | null) {
  return mode === "ai-podcast-guide" || mode === "out-of-scope" || Boolean(promptVersion?.startsWith("library-guide"));
}

export type AskAnswer<S extends AskSource = Citation> = {
  question: string;
  answer: string;
  mode: string;
  citations: S[];
  ai?: {
    run_id: string;
    provider: string;
    model: string;
    api_mode: string;
    reasoning_effort: string;
    latency_ms: number;
  } | null;
  ai_error?: string | null;
  retrieval?: {
    configured_mode: "legacy" | "shadow" | "v2" | "native_lexical";
    active_pipeline: "legacy" | "v2" | "episode_transcript" | "local_fts5";
    coverage?: "full_transcript" | "retrieved_passages";
    run_id?: string | null;
    method?: string;
    candidate_count?: number;
    source_count?: number;
    shadow_source_count?: number;
    fallback?: string;
  };
};

export type ConversationMessage =
  | { id: string; role: "user"; content: string }
  | { id: string; role: "assistant"; content: string; result: AskAnswer };

export type AIRun = {
  id: string;
  task: string;
  question?: string | null;
  provider_name: string;
  model: string;
  status: string;
  started_at: string;
  latency_ms?: number | null;
  retrieval_run_id?: string | null;
};

export type AIRunDetail = AIRun & {
  episode_id?: number | null;
  provider_id?: number | null;
  api_mode: string;
  reasoning_effort: string;
  prompt_version: string;
  finished_at?: string | null;
  error_message?: string | null;
  usage: Record<string, unknown>;
  citations: AskSource[];
  output: string | Record<string, unknown> | null;
};

export type AIProvider = {
  id: number;
  provider_name: string;
  model: string;
  enabled: boolean;
  is_active: boolean;
  has_api_key: boolean;
};
