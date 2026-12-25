import type { PlayerEpisode } from '../../../../packages/podcast-domain/src/player.ts';
import { durationLabel, episodeCoverUrl } from '../../../../packages/podcast-domain/src/episode-presentation.ts';
import { resolveEpisodePlaybackStart } from '../../../../packages/podcast-domain/src/playback-start.ts';
import type { LibraryUserState } from './library-user-state.ts';
import { youtubeVideoID } from './youtube-media.ts';

/** Device repository projection. Native owns file paths and validates media on play. */
export type CatalogEpisode = {
  id: number;
  title: string;
  podcastTitle: string;
  podcastID?: number | null;
  publishedAt?: string | null;
  description?: string | null;
  descriptionHtml?: string | null;
  lastPlayedAt?: number | null;
  userState?: LibraryUserState | null;
  artworkUrl?: string | null;
  podcastArtworkUrl?: string | null;
  durationSeconds?: number | null;
  positionSeconds: number;
  remoteAudioUrl: string | null;
  webpageURL?: string | null;
  hasLocalAudio: boolean;
  audioOrigin?: 'rss' | 'imported';
  workspaceReady?: boolean;
  hasTranscript?: boolean;
};

/** Downloads publish separately; an imported source is never invalidated by that snapshot. */
export function withDownloadAvailability(episode: CatalogEpisode, ready: boolean, state?: string): CatalogEpisode {
  return { ...episode, hasLocalAudio: episode.audioOrigin === 'imported' || !ready
    ? episode.hasLocalAudio : state === 'DOWNLOADED' };
}

export function episodePresentation(episode: CatalogEpisode) {
  if (!Number.isSafeInteger(episode.id) || episode.id <= 0) throw new Error('Invalid episode identity');
  const player: PlayerEpisode = {
    id: episode.id,
    title: episode.title,
    podcastTitle: episode.podcastTitle,
    imageUrl: episodeCoverUrl({ episode_image_url: episode.artworkUrl, podcast_image_url: episode.podcastArtworkUrl }),
    durationSeconds: episode.durationSeconds,
    playPositionSeconds: resolveEpisodePlaybackStart(episode.positionSeconds, episode.durationSeconds),
    media: episodeMedia(episode),
  };
  // Availability is display state only. Native rechecks the managed file at play time.
  let remotePlayable = false;
  try {
    const url = new URL(episode.remoteAudioUrl || '');
    remotePlayable = ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch { /* Missing or malformed enclosures cannot stream. */ }
  return {
    player,
    durationLabel: durationLabel(episode.durationSeconds),
    canPlay: episode.hasLocalAudio || remotePlayable,
  };
}

/** Player media as on Web: a YouTube episode (watch URL enclosure) plays in the embedded YouTube player. */
export function episodeMedia(episode: Pick<CatalogEpisode, 'remoteAudioUrl'>): PlayerEpisode['media'] {
  const videoID = youtubeVideoID(episode.remoteAudioUrl);
  return videoID ? { kind: 'youtube', youtubeVideoId: videoID, sourceUrl: episode.remoteAudioUrl } : { kind: 'audio', sourceUrl: episode.remoteAudioUrl };
}
