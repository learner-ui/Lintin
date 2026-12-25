import type { ASREpisodeState } from '../asr/asr-contract.ts';
import type { DeviceClip } from '../clips/clip-client.ts';
import type { CloudHighlightItem } from '../cloud/cloud-episode-detail.ts';
import type { EpisodeAccess } from '../cloud/cloud-library-mappers.ts';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache.ts';
import type { KnowledgeDocument, KnowledgeState } from '../knowledge/knowledge-client.ts';
import type { EpisodeMetadata } from '../library/episode-reader.ts';
import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types.ts';

export const MAX_TRANSCRIPT_DOC_ENTRIES = 3;
export const MAX_ASR_SNAPSHOT_ENTRIES = 4;
export const MAX_KNOWLEDGE_ENTRIES = 4;
export const MAX_EPISODE_CLIPS_CACHE = 5;

export type CachedEpisodeASRSnapshot = {
  scope: string;
  episode: EpisodeMetadata | null;
  state: ASREpisodeState | null;
  access: EpisodeAccess | null;
  savedHighlights: CloudHighlightItem[];
};

export type CachedKnowledgeEntry = {
  scope: string;
  state: KnowledgeState;
  document: KnowledgeDocument | null;
};

function createBoundedLruMap<V>(maxEntries: number) {
  const map = new Map<string, V>();
  return {
    get(key: string): V | undefined {
      const existing = map.get(key);
      if (existing === undefined) return undefined;
      map.delete(key);
      map.set(key, existing);
      return existing;
    },
    peek(key: string): V | undefined {
      return map.get(key);
    },
    set(key: string, value: V): void {
      map.delete(key);
      map.set(key, value);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    delete(key: string): void {
      map.delete(key);
    },
    deleteMatching(predicate: (key: string) => boolean): void {
      for (const key of Array.from(map.keys())) {
        if (predicate(key)) map.delete(key);
      }
    },
    clear(): void {
      map.clear();
    },
    size(): number {
      return map.size;
    },
  };
}

const transcriptDocCache = createBoundedLruMap<TranscriptSentence[]>(MAX_TRANSCRIPT_DOC_ENTRIES);
const asrSnapshotCache = createBoundedLruMap<CachedEpisodeASRSnapshot>(MAX_ASR_SNAPSHOT_ENTRIES);
const knowledgeCache = createBoundedLruMap<CachedKnowledgeEntry>(MAX_KNOWLEDGE_ENTRIES);
const episodeClipsCache = createBoundedLruMap<DeviceClip[]>(MAX_EPISODE_CLIPS_CACHE);

export function clearAllEpisodeRamCaches(): void {
  transcriptDocCache.clear();
  asrSnapshotCache.clear();
  knowledgeCache.clear();
  episodeClipsCache.clear();
}

export function evictEpisodeRamCaches(scope: string, episodeID: number): void {
  const exactKey = `${scope}:${episodeID}`;
  const docPrefix = `${scope}:${episodeID}:`;
  asrSnapshotCache.delete(exactKey);
  knowledgeCache.delete(exactKey);
  episodeClipsCache.delete(exactKey);
  transcriptDocCache.deleteMatching(key => key.startsWith(docPrefix));
}

registerCloudScopeClearHandler(clearAllEpisodeRamCaches);

export function readCachedSentences(scopedKey: string | null): TranscriptSentence[] | null {
  if (!scopedKey) return null;
  return transcriptDocCache.get(scopedKey) ?? null;
}

export function writeCachedSentences(scopedKey: string, sentences: TranscriptSentence[]): void {
  transcriptDocCache.set(scopedKey, sentences);
}

export function deleteCachedSentences(scopedKey: string): void {
  transcriptDocCache.delete(scopedKey);
}

export function transcriptDocCacheSize(): number {
  return transcriptDocCache.size();
}

export function readASRSnapshot(scope: string, episodeID: number): CachedEpisodeASRSnapshot | null {
  const entry = asrSnapshotCache.get(`${scope}:${episodeID}`);
  if (!entry || entry.scope !== scope) return null;
  return entry;
}

export function writeASRSnapshot(
  scope: string,
  episodeID: number,
  patch: Partial<Omit<CachedEpisodeASRSnapshot, 'scope'>>,
): void {
  const key = `${scope}:${episodeID}`;
  const existing = asrSnapshotCache.peek(key);
  asrSnapshotCache.set(key, {
    scope,
    episode: patch.episode !== undefined ? patch.episode : (existing?.episode ?? null),
    state: patch.state !== undefined ? patch.state : (existing?.state ?? null),
    access: patch.access !== undefined ? patch.access : (existing?.access ?? null),
    savedHighlights: patch.savedHighlights !== undefined ? patch.savedHighlights : (existing?.savedHighlights ?? []),
  });
}

export function asrSnapshotCacheSize(): number {
  return asrSnapshotCache.size();
}

export function readCachedKnowledge(scope: string, episodeID: number): CachedKnowledgeEntry | null {
  const entry = knowledgeCache.get(`${scope}:${episodeID}`);
  return entry && entry.scope === scope ? entry : null;
}

export function writeCachedKnowledge(
  scope: string,
  episodeID: number,
  state: KnowledgeState,
  document: KnowledgeDocument | null,
): void {
  knowledgeCache.set(`${scope}:${episodeID}`, { scope, state, document });
}

export function knowledgeCacheSize(): number {
  return knowledgeCache.size();
}

export function readCachedEpisodeClips(scope: string, episodeID: number): DeviceClip[] {
  return episodeClipsCache.get(`${scope}:${episodeID}`) ?? [];
}

export function writeCachedEpisodeClips(scope: string, episodeID: number, items: DeviceClip[]): void {
  episodeClipsCache.set(`${scope}:${episodeID}`, items);
}

export function episodeClipsCacheSize(): number {
  return episodeClipsCache.size();
}
