import type { ClipDetailData } from '../../../../web/app/dashboard/clips/[id]/clip-detail-types.ts';
import { validateClipSummaryState, type ClipSummaryState } from '../../../../web/app/dashboard/clips/[id]/clip-summary-contract.ts';
import type { CatalogEpisode } from '../library/catalog.ts';
import { readLibrarySnapshot } from '../library/library-contract.ts';
import { readLibraryUserState, type LibraryUserState } from '../library/library-user-state.ts';
import { readSavedListPodcast, type DeviceSavedList, type ListKind, type SavedListPodcast } from '../lists/saved-lists-client.ts';
import { readLibraryPodcasts, readPodcastDetail } from '../podcasts/podcast-catalog-client.ts';
import type { PodcastDetailData } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-types.ts';
import type { LibraryPodcast } from '../../../../web/app/dashboard/podcasts/library-podcast-types.ts';
import { readClip, type DeviceClip } from '../clips/clip-client.ts';
import { optimizeMobileArtworkUrl } from './cloud-artwork-url.ts';
import { registerCloudScopeClearHandler } from './cloud-persistent-cache.ts';

export type EpisodeAccess = {
  locked: boolean;
  unlock_cost: number;
  preview: string | null;
};

type RawRecord = Record<string, unknown>;

const CLIP_ID_RE = /^[0-9a-f]{32}$/;
const MAX_EPOCH_SECONDS = 8.64e12;
const LIST_KINDS = new Set<ListKind>(['episodes', 'podcasts', 'clips']);

function asRecord(value: unknown, label: string): RawRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}格式无效。`);
  }
  return value as RawRecord;
}

function positiveInt(value: unknown): number | null {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function nonNegInt(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
}

function nonNegFloat(value: unknown): number | null {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function positiveFloat(value: unknown): number | null {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

export function normalizeEpochSeconds(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const seconds = value > 1e11 ? Math.floor(value / 1000) : value;
    return seconds <= MAX_EPOCH_SECONDS ? seconds : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric >= 0 && /^\d+(?:\.\d+)?$/.test(trimmed)) {
      const seconds = numeric > 1e11 ? Math.floor(numeric / 1000) : numeric;
      return seconds <= MAX_EPOCH_SECONDS ? seconds : null;
    }
    const iso = normalizeIsoTimestamp(trimmed);
    if (!iso) return null;
    const seconds = Math.floor(Date.parse(iso) / 1000);
    return seconds >= 0 && seconds <= MAX_EPOCH_SECONDS ? seconds : null;
  }
  return null;
}

export function sanitizeWebpageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
      return url.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export class EpisodeRevisionTracker {
  private readonly revisions = new Map<number, number>();

  current(episodeID: number): number {
    return this.revisions.get(episodeID) ?? 0;
  }

  bump(episodeID: number, expectedRevision?: number): number {
    const base = Math.max(this.revisions.get(episodeID) ?? 0, expectedRevision ?? 0);
    const next = base + 1;
    this.revisions.set(episodeID, next);
    return next;
  }

  reset(): void {
    this.revisions.clear();
  }
}

export const cloudEpisodeRevisions = new EpisodeRevisionTracker();

const nonStreamableCloudUploads = new Set<number>();
const MAX_REMEMBERED_SHOWNOTES = 32;
const knownEpisodeDescriptionHtml = new Map<number, string>();

function rememberEpisodeDescriptionHtml(episodeID: number, html: string): void {
  knownEpisodeDescriptionHtml.delete(episodeID);
  knownEpisodeDescriptionHtml.set(episodeID, html);
  while (knownEpisodeDescriptionHtml.size > MAX_REMEMBERED_SHOWNOTES) {
    const oldest = knownEpisodeDescriptionHtml.keys().next().value;
    if (oldest === undefined) break;
    knownEpisodeDescriptionHtml.delete(oldest);
  }
}

export function clearCloudEpisodeMapperCaches(): void {
  cloudEpisodeRevisions.reset();
  nonStreamableCloudUploads.clear();
  knownEpisodeDescriptionHtml.clear();
}

registerCloudScopeClearHandler(clearCloudEpisodeMapperCaches);

export function recordCloudEpisodeStreamability(episodeID: number, canStream: boolean): void {
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return;
  if (canStream) nonStreamableCloudUploads.delete(episodeID);
  else nonStreamableCloudUploads.add(episodeID);
}

export function isCloudUploadStreamable(episode: Pick<CatalogEpisode, 'id' | 'audioOrigin' | 'hasLocalAudio'>): boolean {
  return episode.audioOrigin === 'imported' && !episode.hasLocalAudio && !nonStreamableCloudUploads.has(episode.id);
}

function hasEpisodeUserStateFields(row: RawRecord): boolean {
  return ['starred', 'completed', 'is_read', 'in_library', 'in_inbox'].some(key => row[key] !== undefined);
}

export function mapCloudEpisodeUserState(
  episodeID: number,
  raw: unknown,
  options?: { revision?: number; tracker?: EpisodeRevisionTracker },
): LibraryUserState {
  const row = asRecord(raw, '单集状态');
  const tracker = options?.tracker ?? cloudEpisodeRevisions;
  const starred = Boolean(row.starred);
  const completed = Boolean(row.completed);
  const isRead = row.is_read !== undefined ? Boolean(row.is_read) : completed;
  const inLibrary = row.in_library !== undefined ? Boolean(row.in_library) : true;
  const inInbox = inLibrary && !completed && Boolean(row.in_inbox);
  const revision = options?.revision ?? tracker.current(episodeID);
  return readLibraryUserState({ episodeID, starred, completed, isRead, inLibrary, inInbox, revision }, episodeID);
}

export function mapCloudEpisodeBridgeRow(
  raw: unknown,
  tracker: EpisodeRevisionTracker = cloudEpisodeRevisions,
): Record<string, unknown> {
  const row = asRecord(raw, '单集数据');
  const id = positiveInt(row.id);
  if (!id) throw new Error('单集标识无效。');
  const podcastID = positiveInt(row.podcast_id ?? row.podcastID) ?? 1;
  const audioOrigin = row.import_source_type === 'local_upload' ? 'imported' : 'rss';
  if (typeof row.audio_status === 'string') {
    recordCloudEpisodeStreamability(id, row.audio_status !== 'purged');
  }
  const media = row.media && typeof row.media === 'object' ? (row.media as RawRecord) : null;
  const mediaSource = nullableText(media?.source_url) ?? nullableText(row.remote_audio_url) ?? nullableText(row.enclosure_url);
  const remoteAudioUrl = audioOrigin === 'imported' ? null : (mediaSource && mediaSource.trim() ? mediaSource : null);
  const transcriptStatus = typeof row.transcript_status === 'string' ? row.transcript_status : null;
  const hasTranscript = transcriptStatus !== null
    ? transcriptStatus === 'succeeded'
    : typeof row.has_corrected === 'boolean'
      ? row.has_corrected
      : undefined;
  const workspaceReady = row.workspace_ready !== undefined && row.workspace_ready !== null
    ? Boolean(row.workspace_ready)
    : undefined;
  const userState = hasEpisodeUserStateFields(row) ? mapCloudEpisodeUserState(id, row, { tracker }) : undefined;

  const rawDescriptionHtml = nullableText(row.description_html ?? row.descriptionHtml);
  let descriptionHtml: string | null = null;
  if (rawDescriptionHtml && rawDescriptionHtml.trim()) {
    descriptionHtml = rawDescriptionHtml;
    rememberEpisodeDescriptionHtml(id, rawDescriptionHtml);
  } else {
    descriptionHtml = knownEpisodeDescriptionHtml.get(id) ?? null;
  }

  return {
    id,
    podcastID,
    title: typeof row.title === 'string' ? row.title : '',
    podcastTitle: typeof row.podcast_title === 'string' ? row.podcast_title : '',
    artworkUrl: optimizeMobileArtworkUrl(row.episode_image_url) ?? optimizeMobileArtworkUrl(row.artwork_url) ?? null,
    podcastArtworkUrl: optimizeMobileArtworkUrl(row.podcast_image_url) ?? null,
    publishedAt: normalizeIsoTimestamp(row.published_at),
    durationSeconds: positiveFloat(row.duration_seconds),
    description: nullableText(row.description),
    descriptionHtml,
    webpageURL: sanitizeWebpageUrl(row.episode_url ?? row.webpage_url),
    positionSeconds: nonNegFloat(row.play_position_seconds) ?? 0,
    lastPlayedAt: normalizeEpochSeconds(row.last_played_at),
    hasLocalAudio: false,
    audioOrigin,
    remoteAudioUrl,
    ...(workspaceReady === undefined ? {} : { workspaceReady }),
    ...(hasTranscript === undefined ? {} : { hasTranscript }),
    ...(userState ? { userState } : {}),
  };
}

export function mapCloudEpisodesSnapshot(
  rawList: unknown,
  tracker: EpisodeRevisionTracker = cloudEpisodeRevisions,
): CatalogEpisode[] {
  const items = Array.isArray(rawList)
    ? rawList
    : rawList && typeof rawList === 'object' && Array.isArray((rawList as RawRecord).episodes)
      ? ((rawList as RawRecord).episodes as unknown[])
      : null;
  if (!items) throw new Error('云端资料库返回了无效的单集列表。');
  return readLibrarySnapshot({
    episodes: items.map(item => mapCloudEpisodeBridgeRow(item, tracker)),
  });
}

export function readEpisodeAccess(detail: unknown): EpisodeAccess {
  if (!detail || typeof detail !== 'object') return { locked: false, unlock_cost: 0, preview: null };
  const record = detail as RawRecord;
  const access = record.access && typeof record.access === 'object' ? (record.access as RawRecord) : null;
  const insights = record.insights && typeof record.insights === 'object' ? (record.insights as RawRecord) : null;
  const locked = Boolean(access?.locked);
  const unlockCost = nonNegInt(access?.unlock_cost, 0);
  const preview = nullableText(access?.preview) ?? (locked ? nullableText(insights?.summary) : null);
  return { locked, unlock_cost: unlockCost, preview };
}

export function mapCloudSavedListPodcast(raw: unknown): SavedListPodcast {
  const row = asRecord(raw, '播客数据');
  const episodeCount = nonNegInt(row.episode_count ?? row.episodes, 0);
  const libraryEpisodeCount = Math.min(episodeCount, nonNegInt(row.library_episode_count ?? row.library_episodes, 0));
  const listID = positiveInt(row.list_id);
  const mapped: SavedListPodcast = {
    id: positiveInt(row.id) ?? 0,
    title: typeof row.title === 'string' ? row.title : '',
    image_url: optimizeMobileArtworkUrl(row.image_url),
    feed_url: typeof row.feed_url === 'string' ? row.feed_url : '',
    following: Boolean(row.following),
    starred: Boolean(row.starred),
    episode_count: episodeCount,
    latest_published_at: normalizeIsoTimestamp(row.latest_published_at),
    list_id: listID,
    list_name: nullableText(row.list_name),
    author: nullableText(row.author),
    description: nullableText(row.description),
    notifications_enabled: Boolean(row.notifications_enabled),
    library_episode_count: libraryEpisodeCount,
    resolved_at: normalizeIsoTimestamp(row.resolved_at),
  };
  return readSavedListPodcast(mapped);
}

export function mapCloudLibraryPodcasts(rawList: unknown): LibraryPodcast[] {
  const items = Array.isArray(rawList)
    ? rawList
    : rawList && typeof rawList === 'object' && Array.isArray((rawList as RawRecord).podcasts)
      ? ((rawList as RawRecord).podcasts as unknown[])
      : null;
  if (!items) throw new Error('云端播客列表返回了无效数据。');
  return readLibraryPodcasts({
    podcasts: items.map(item => mapCloudSavedListPodcast(item)),
  });
}

export function mapCloudPodcastDetail(raw: unknown, podcastID: number): PodcastDetailData {
  const row = raw && typeof raw === 'object' && 'podcast' in (raw as RawRecord)
    ? (raw as RawRecord).podcast
    : raw;
  return readPodcastDetail({ podcast: mapCloudSavedListPodcast(row) }, podcastID);
}

function dedupePositiveInts(values: unknown[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const value of values) {
    const id = positiveInt(value);
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function dedupeClipIDs(values: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && CLIP_ID_RE.test(value) && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

export function needsSavedListHydration(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const row = raw as RawRecord;
  const episodeCount = nonNegInt(row.episode_count, 0);
  const podcastCount = nonNegInt(row.podcast_count, 0);
  const clipCount = nonNegInt(row.clip_count, 0);
  const episodes = Array.isArray(row.episodes) ? row.episodes.length : 0;
  const podcasts = Array.isArray(row.podcasts) ? row.podcasts.length : 0;
  const clips = Array.isArray(row.clips) ? row.clips.length : 0;
  return episodeCount > episodes || podcastCount > podcasts || clipCount > clips;
}

export function mapCloudSavedList(raw: unknown): DeviceSavedList {
  const row = asRecord(raw, '列表');
  const id = positiveInt(row.id);
  if (!id || typeof row.name !== 'string' || !row.name.trim()) {
    throw new Error('列表格式无效。');
  }
  const rawKind = row.kind;
  const kind: ListKind | null = typeof rawKind === 'string' && LIST_KINDS.has(rawKind as ListKind)
    ? (rawKind as ListKind)
    : null;
  const episodeIDs = Array.isArray(row.episodeIDs)
    ? dedupePositiveInts(row.episodeIDs)
    : Array.isArray(row.episodes)
      ? dedupePositiveInts(row.episodes.map(item => (item && typeof item === 'object' ? (item as RawRecord).id : item)))
      : [];
  const podcastIDs = Array.isArray(row.podcastIDs)
    ? dedupePositiveInts(row.podcastIDs)
    : Array.isArray(row.podcasts)
      ? dedupePositiveInts(row.podcasts.map(item => (item && typeof item === 'object' ? (item as RawRecord).id : item)))
      : [];
  const clipIDs = Array.isArray(row.clipIDs)
    ? dedupeClipIDs(row.clipIDs)
    : Array.isArray(row.clips)
      ? dedupeClipIDs(row.clips.map(item => (item && typeof item === 'object' ? (item as RawRecord).id : item)))
      : [];

  return {
    id,
    name: row.name,
    kind,
    description: nullableText(row.description),
    icon: typeof row.icon === 'string' && row.icon.trim() ? row.icon : 'list-music',
    episodeIDs,
    podcastIDs,
    clipIDs,
  };
}

export function mapCloudClip(raw: unknown): DeviceClip {
  const row = asRecord(raw, '片段');
  const start = Number(row.start_seconds);
  const end = Number(row.end_seconds);
  const durationRaw = Number(row.duration_seconds);
  const durationSeconds = Number.isFinite(durationRaw) && durationRaw > 0
    ? durationRaw
    : Number.isFinite(start) && Number.isFinite(end) && end > start
      ? Number((end - start).toFixed(3))
      : 0;
  const byteCount = Number(row.byte_count);
  const normalized: Record<string, unknown> = {
    id: row.id,
    episode_id: row.episode_id,
    podcast_id: row.podcast_id,
    start_seconds: start,
    end_seconds: end,
    duration_seconds: durationSeconds,
    title: typeof row.title === 'string' ? row.title : '',
    status: row.status === 'SUCCEEDED' ? 'SUCCEEDED' : row.status,
    created_at: normalizeIsoTimestamp(row.created_at) ?? new Date(0).toISOString(),
    episode_title: typeof row.episode_title === 'string' ? row.episode_title : '',
    podcast_title: typeof row.podcast_title === 'string' ? row.podcast_title : '',
    episode_image_url: optimizeMobileArtworkUrl(row.episode_image_url),
    podcast_image_url: optimizeMobileArtworkUrl(row.podcast_image_url),
    list_id: positiveInt(row.list_id),
    added_at: normalizeIsoTimestamp(row.added_at),
    list_name: nullableText(row.list_name),
    excerpt: typeof row.excerpt === 'string' ? row.excerpt : '',
    byte_count: Number.isSafeInteger(byteCount) && byteCount >= 0 ? byteCount : 0,
  };
  return readClip(normalized);
}

export function mapCloudClipDetail(raw: unknown, clipID: string, summaryOverride?: ClipSummaryState): ClipDetailData {
  const row = asRecord(raw, '片段详情');
  const clipSource = 'clip' in row && row.clip && typeof row.clip === 'object' ? row.clip : row;
  const clip = mapCloudClip(clipSource);
  if (clip.id !== clipID) throw new Error('片段身份不一致。');
  const summaryState = summaryOverride ?? validateClipSummaryState({
    status: typeof row.summary_status === 'string' ? row.summary_status : 'NOT_STARTED',
    summary: row.summary ?? null,
    error: nullableText(row.error),
    run_id: nullableText(row.run_id),
  });
  const sentences = Array.isArray(row.sentences)
    ? row.sentences.map(item => {
        const sentence = asRecord(item, '片段句');
        return {
          ...(sentence.id !== undefined ? { id: sentence.id as string | number } : {}),
          text: typeof sentence.text === 'string' ? sentence.text : '',
          speaker: nullableText(sentence.speaker),
          start_seconds: Number(sentence.start_seconds ?? 0),
          end_seconds: Number(sentence.end_seconds ?? 0),
        };
      })
    : [];
  const paragraphIDs = Array.isArray(row.paragraph_ids)
    ? row.paragraph_ids.map(item => (typeof item === 'string' ? item : null))
    : undefined;
  return {
    ...clip,
    source_layer: typeof row.source_layer === 'string' && row.source_layer ? row.source_layer : 'raw',
    sentences,
    ...(paragraphIDs ? { paragraph_ids: paragraphIDs } : {}),
    summary_status: summaryState.status,
    summary: summaryState.summary,
  };
}
