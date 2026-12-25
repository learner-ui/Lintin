import type { TranscriptSentence } from "./transcript/transcript-types";
export type { ASRProfile } from "../../../../lib/asr-types";

export type OutlineItem = {
  title: string;
  group?: string;
  start_seconds?: number | null;
  end_seconds?: number | null;
  preview?: string;
};

export type Segment = {
  id: number;
  start_seconds: number;
  end_seconds: number;
  text: string;
  speaker?: string | null;
};

export type Section = { title: string; paragraphs: string[] };

export type MindmapNode = {
  name: string;
  kind?: "group" | "chapter";
  timestamp?: number | null;
  children?: Array<string | MindmapNode>;
};

export type AIKnowledge = {
  summary?: string;
  takeaways?: string[];
  outline?: Array<{
    title: string;
    group?: string;
    source_outline_index?: number | null;
    start_seconds?: number | null;
    timestamp?: number | null;
    preview?: string;
  }>;
  mindmap?: { name?: string; children?: MindmapNode[] };
  keywords?: Array<{
    keyword: string;
    explanation?: string;
    source_quote?: string;
    start_seconds?: number | null;
  }>;
  highlights?: Array<{ text: string; source_quote?: string; start_seconds?: number | null; reason?: string }>;
  qa?: Array<{
    question: string;
    answer: string;
    source_quote?: string;
    start_seconds?: number | null;
  }>;
};

export type AIReview = {
  verdict?: string;
  limitations?: string[];
  issues?: Array<{
    type?: string;
    severity?: string;
    corrected_quote?: string;
    raw_quote?: string;
    suggestion?: string;
    reason?: string;
    start_seconds?: number | null;
    needs_audio_review?: boolean;
  }>;
};

export type AITranscriptCleanup = {
  segments: Array<{
    segment_id: string;
    corrected_text: string;
    decision: "changed" | "unchanged";
    changes: Array<{
      source: string;
      target: string;
      type: "entity" | "homophone" | "numeric_format" | "punctuation" | "token_merge";
      confidence: number;
      evidence:
        | "episode_context"
        | "verified_context"
        | "glossary"
        | "deterministic_rule"
        | "web_verified"
        | "uncertain";
      evidence_urls?: string[];
      evidence_titles?: string[];
    }>;
  }>;
  rejected_segments?: Array<{ segment_id: string; reason: string }>;
  context_entity_resolutions?: Array<{
    segment_id?: string;
    source_text: string;
    target_text: string;
    status: "accepted_context";
    reason?: string;
    confidence?: number;
  }>;
};

export type EpisodeTranslationOutput = {
  language_code: string;
  language_label: string;
  summary: string;
  takeaways: string[];
  outline: Array<{ title: string; preview: string }>;
  mindmap: NonNullable<AIKnowledge["mindmap"]>;
  keywords: Array<{ keyword: string; explanation: string }>;
  highlights: Array<{ text: string; reason: string }>;
  qa: Array<{ question: string; answer: string }>;
  transcript: Array<{ sentence_id: string; text: string }>;
};

export type EpisodeTranslationRun = {
  language_code: string;
  language_label: string;
  short_code: string;
  status: "MISSING" | "RUNNING" | "SUCCEEDED" | "FAILED";
  run_id?: string;
  provider_id?: number;
  provider?: string;
  model?: string;
  prompt_version?: string;
  created_at?: string;
  latency_ms?: number | null;
  error_message?: string | null;
  output?: EpisodeTranslationOutput;
  /** A saved legacy result is readable, but omitted translated knowledge. */
  needs_retry?: boolean;
};

export type EpisodeTranslationDisplayMode = "hidden" | "bilingual" | "translation_only";

export type AIProvider = {
  id: number;
  provider_name: string;
  model: string;
  enabled: boolean;
  is_active: boolean;
  has_api_key: boolean;
};

export type SummaryPreview = {
  task: "summary_preview";
  output: { summary: string };
  summary_mode: "feature_lead" | "daily_digest" | "single_thesis" | "narrative_history" | "english_interview";
  summary_candidate: boolean;
  summary_plan_run_id: string;
  summary_render_run_id: string;
  prompt_versions: { plan: string; render: string };
  source_sha256: string;
  provider?: string;
  model?: string;
  reused?: boolean;
  latency_ms?: number | null;
};

export type AIArtifact<T> = {
  run_id: string;
  provider: string;
  model: string;
  api_mode: string;
  reasoning_effort: string;
  prompt_version?: string;
  input_sha256: string;
  created_at: string;
  latency_ms?: number | null;
  output: T;
  display_output?: T;
};

export type RelatedEpisode = {
  id: number;
  title: string;
  podcast_title: string;
  episode_image_url?: string | null;
  podcast_image_url?: string | null;
  published_at: string;
  duration_seconds?: number | null;
};

export type EpisodeClip = {
  id: string;
  title: string;
  start_seconds: number;
  end_seconds: number;
  status: string;
  created_at: string;
  list_id?: number | null;
  list_name?: string | null;
};

export type EpisodeDetail = {
  /** Hosted mode, processed episodes only: whether the current user still has to unlock it. */
  access?: { locked: boolean; unlock_cost: number; preview?: string };
  episode: {
    id: number;
    podcast_id: number;
    title: string;
    podcast_title: string;
    podcast_author?: string;
    episode_image_url?: string | null;
  podcast_image_url?: string;
    published_at: string;
    duration_seconds?: number;
    description?: string;
    description_html?: string;
    episode_url?: string | null;
  };
  title: string;
  media: {
    kind: "audio" | "youtube";
    source_url?: string | null;
    youtube_video_id?: string | null;
  };
  transcript_markdown: string;
  sections: Section[];
  segments: Segment[];
  sentences: TranscriptSentence[];
  insights: {
    summary: string;
    outline: OutlineItem[];
    mindmap: { name: string; children: MindmapNode[] };
    keywords: Array<{ keyword: string; count: number; source: string }>;
    top_takeaways: string[];
  };
  state: {
    starred: number;
    completed: number;
    is_read?: number;
    in_library?: number;
    queued: number;
    queue_position?: number | null;
    list_name?: string | null;
    play_position_seconds: number;
  };
  highlights: Array<{
    id: number;
    selected_text: string;
    note?: string | null;
    start_seconds?: number | null;
    end_seconds?: number | null;
  }>;
  clips: EpisodeClip[];
  ai: {
    knowledge?: AIArtifact<AIKnowledge> | null;
    review?: AIArtifact<AIReview> | null;
    cleanup?: AIArtifact<AITranscriptCleanup> | null;
    settings: {
      enabled: boolean;
      configured: boolean;
      active_provider_id: number;
      providers: AIProvider[];
    };
  };
  navigation: {
    previous?: { id: number; title: string } | null;
    next?: { id: number; title: string } | null;
  };
  related: RelatedEpisode[];
  quality: {
    review_gate: string;
    corrected_sha256: string;
    has_audio: boolean;
    can_stream: boolean;
    audio_source: "local" | "remote" | "missing";
    has_corrected: boolean;
    workspace_ready: boolean;
    human_gold: boolean;
    paid_api_used: boolean;
    ai_provider_used?: boolean;
  };
};

export type WorkspaceTab = "summary" | "mindmap" | "transcript" | "clips" | "keywords" | "highlights" | "shownotes";
export type { WorkspaceMode } from "../../../../features/workspace/workspace-layout-preference";
export type NamedList = {
  kind?: "episodes" | "podcasts" | "clips" | null;
  icon?: string;
  clip_count?: number;
  id: number;
  name: string;
  description?: string | null;
  episode_count: number;
  podcast_count?: number;
};

export type ProcessingJob = {
  job_id: string;
  episode_id?: number | null;
  kind: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "STALE";
  stage: "queued" | "preparing_audio" | "downloading_audio" | "loading_model" | "transcribing" | "finalizing" | "cleaning_transcript" | "generating_knowledge" | "completed" | "failed";
  progress: number;
  activity?: ProcessingJob["stage"] | "planning_content" | "drafting_content" | "editing_content" | "summarizing_content" | "publishing_content";
  progress_is_estimate?: boolean;
  estimated_duration_seconds?: number;
  elapsed_seconds?: number;
  stage_detail?: string | null;
  batch_index?: number | null;
  batch_count?: number | null;
  batch_completed?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string | null;
};

export type ASRRun = {
  id: string;
  attempt: number;
  purpose: "EPISODE_TRANSCRIPTION";
  provider_profile_name?: string | null;
  provider_type: string;
  model: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "STOPPED";
  request_outcome?: "not_submitted" | "rejected" | "accepted" | "unknown" | null;
  error_category?: string | null;
  requested_language?: string | null;
  detected_language?: string | null;
  audio_duration_seconds: number;
  latency_ms?: number | null;
  network_request_performed: boolean;
  audio_uploaded: boolean;
  provider_request_id_hint?: string | null;
  transcript_sha256?: string | null;
  word_count?: number | null;
  segment_count?: number | null;
  speaker_count?: number | null;
  audio_sha256: string;
  config_sha256: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string | null;
  processing_status?: ProcessingJob["status"] | null;
  processing_stage?: ProcessingJob["stage"] | null;
  processing_error_message?: string | null;
  processing_finished_at?: string | null;
};
