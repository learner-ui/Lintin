import type { CatalogEpisode } from './catalog.ts';
import { readLibraryUserState } from './library-user-state.ts';

export function readLibrarySnapshot(value: unknown): CatalogEpisode[] {
  if (!value || typeof value !== 'object' || !('episodes' in value) || !Array.isArray(value.episodes)) {
    throw new Error('本机资料库返回了无效数据。');
  }
  const ids = new Set<number>();
  return value.episodes.map((item: unknown) => {
    if (!item || typeof item !== 'object') throw new Error('无效的节目记录。');
    const row = item as Record<string, unknown>;
    const nullableString = (key: string) => row[key] == null || typeof row[key] === 'string';
    const validPublication = row.publishedAt == null || (typeof row.publishedAt === 'string'
      && Number.isFinite(Date.parse(row.publishedAt))
      && new Date(row.publishedAt).toISOString() === row.publishedAt);
    if (!Number.isSafeInteger(row.id) || Number(row.id) <= 0 || ids.has(Number(row.id))
      || typeof row.title !== 'string' || typeof row.podcastTitle !== 'string'
      || typeof row.positionSeconds !== 'number' || !Number.isFinite(row.positionSeconds) || row.positionSeconds < 0
      || typeof row.hasLocalAudio !== 'boolean'
      || (row.workspaceReady != null && typeof row.workspaceReady !== 'boolean')
      || (row.hasTranscript != null && typeof row.hasTranscript !== 'boolean')
      || (row.audioOrigin != null && !['rss', 'imported'].includes(String(row.audioOrigin)))
      || (row.audioOrigin === 'imported' && row.remoteAudioUrl != null)
      || !['remoteAudioUrl', 'artworkUrl', 'podcastArtworkUrl', 'description', 'descriptionHtml', 'webpageURL'].every(nullableString)
      || (row.webpageURL != null && !isWebpageURL(row.webpageURL))
      || (row.podcastID != null && (!Number.isSafeInteger(row.podcastID) || Number(row.podcastID) <= 0))
      || !validPublication
      || (row.lastPlayedAt != null && (typeof row.lastPlayedAt !== 'number' || !Number.isFinite(row.lastPlayedAt)
        || row.lastPlayedAt < 0 || row.lastPlayedAt > 8.64e12))
      || (row.durationSeconds != null && (typeof row.durationSeconds !== 'number' || !Number.isFinite(row.durationSeconds) || row.durationSeconds <= 0))) {
      throw new Error('无效的节目记录。');
    }
    ids.add(Number(row.id));
    return {
      id: Number(row.id), title: row.title, podcastTitle: row.podcastTitle,
      podcastID: row.podcastID as number | null ?? null,
      publishedAt: row.publishedAt as string | null ?? null,
      description: row.description as string | null ?? null,
      descriptionHtml: row.descriptionHtml as string | null ?? null,
      lastPlayedAt: row.lastPlayedAt as number | null ?? null,
      userState: row.userState == null ? null : readLibraryUserState(row.userState, Number(row.id)),
      positionSeconds: row.positionSeconds, hasLocalAudio: row.hasLocalAudio,
      // Older bridges omit readiness; absence stays unknown instead of becoming "not ready".
      ...(row.workspaceReady == null ? {} : { workspaceReady: row.workspaceReady as boolean }),
      ...(row.hasTranscript == null ? {} : { hasTranscript: row.hasTranscript as boolean }),
      audioOrigin: row.audioOrigin as 'rss' | 'imported' ?? 'rss',
      remoteAudioUrl: row.remoteAudioUrl as string | null ?? null,
      webpageURL: row.webpageURL as string | null ?? null,
      artworkUrl: row.artworkUrl as string | null ?? null,
      podcastArtworkUrl: row.podcastArtworkUrl as string | null ?? null,
      durationSeconds: row.durationSeconds as number | null ?? null,
    };
  });
}

function isWebpageURL(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}
