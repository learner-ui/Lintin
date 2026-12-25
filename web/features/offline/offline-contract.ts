import type { AIArtifact, AIKnowledge, EpisodeDetail, EpisodeTranslationRun } from "../../app/dashboard/episodes/[id]/episode-types";
import type { TranscriptSentence } from "../../app/dashboard/episodes/[id]/transcript/transcript-types";

/** A copy owned by Downloads. Deleting it never deletes the episode's source artifacts. */
export type OfflineText = { sentences: TranscriptSentence[]; knowledge: AIArtifact<AIKnowledge> | null };
export type OfflineEpisode = {
  schemaVersion: 1;
  episode: EpisodeDetail["episode"];
  text: OfflineText | null;
  translations: EpisodeTranslationRun[];
  audio: boolean;
  savedAt: number;
  revision: number;
};
export type OfflineDraft = Pick<OfflineEpisode, "episode" | "text" | "translations"> & { canDownloadAudio: boolean };
export type DownloadSelection = { text: boolean; audio: boolean; languages: string[] };
export type DownloadProgress = { stage: "text" | "audio" | "saving"; received?: number; total?: number };
export type OfflineSummary = Pick<OfflineEpisode, "episode" | "audio" | "savedAt"> & { hasText: boolean };
export interface OfflinePort {
  /** Device source content already lives locally; only audio is downloaded/removed. */
  readonly localText?: boolean;
  list(signal: AbortSignal): Promise<OfflineSummary[]>;
  read(id: number, signal: AbortSignal): Promise<OfflineEpisode | null>;
  save(draft: OfflineDraft, selection: DownloadSelection, progress: (value: DownloadProgress) => void, signal: AbortSignal): Promise<void>;
  remove(id: number, signal: AbortSignal): Promise<void>;
}

export function prepareOfflineCopy(draft: OfflineDraft, selection: DownloadSelection, previous: OfflineEpisode | null): OfflineEpisode {
  if (!selection.text && !selection.audio && !selection.languages.length) throw new Error("请先选择下载内容。");
  if (selection.text && !draft.text) throw new Error("本集还没有可保存的文本。");
  if (selection.audio && !draft.canDownloadAudio) throw new Error("本集没有可下载的音频。");
  const text = selection.text ? draft.text : previous?.text ?? null;
  if (selection.languages.length && !text) throw new Error("请先选择或下载文本。");
  // A refreshed source invalidates old translated copies; don't pair translations with different sentence IDs.
  const changedSource = selection.text && JSON.stringify(previous?.text) !== JSON.stringify(text);
  const translations = new Map((changedSource ? [] : previous?.translations ?? []).map(item => [item.language_code, item]));
  for (const language of selection.languages) {
    const run = draft.translations.find(item => item.language_code === language && item.status === "SUCCEEDED" && item.output);
    if (!run) throw new Error("该语言的翻译尚未完成，请刷新后重试。");
    translations.set(language, run);
  }
  return structuredClone({ schemaVersion: 1, episode: draft.episode, text, translations: [...translations.values()],
    audio: previous?.audio ?? false, savedAt: Date.now(), revision: previous?.revision ?? 0 });
}

export function readOfflineEpisode(value: unknown): OfflineEpisode {
  const row = value as Partial<OfflineEpisode> | null;
  if (!row || row.schemaVersion !== 1 || !row.episode || !Number.isSafeInteger(row.episode.id) || row.episode.id <= 0
    || typeof row.episode.title !== "string" || typeof row.episode.podcast_title !== "string"
    || typeof row.audio !== "boolean" || !Number.isFinite(row.savedAt) || !Number.isSafeInteger(row.revision)
    || !Array.isArray(row.translations) || (row.text !== null && (!row.text || !Array.isArray(row.text.sentences)))) {
    throw new Error("离线副本无法读取，请重新下载。");
  }
  return row as OfflineEpisode;
}
