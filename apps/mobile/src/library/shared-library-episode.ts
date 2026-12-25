import type { EpisodeListItem } from '../../../../packages/podcast-domain/src/library-episode.ts';
import type { CatalogEpisode } from './catalog.ts';
import { youtubeVideoID } from './youtube-media.ts';
import { listDescription } from '../../../../packages/podcast-domain/src/episode-text.ts';

/** DTO mapping only; never infer AI readiness, read state or stars from audio availability. */
export function sharedLibraryEpisode(episode: CatalogEpisode): EpisodeListItem {
  if (!Number.isSafeInteger(episode.podcastID) || (episode.podcastID ?? 0) <= 0) {
    throw new Error('本机资料库缺少播客标识。');
  }
  const videoID = youtubeVideoID(episode.remoteAudioUrl);
  return {
    id: episode.id,
    podcast_id: episode.podcastID!,
    title: episode.title,
    podcast_title: episode.podcastTitle,
    episode_image_url: episode.artworkUrl,
    podcast_image_url: episode.podcastArtworkUrl,
    duration_seconds: episode.durationSeconds,
    published_at: episode.publishedAt,
    // Web rows receive desktop's plain-text summary (`truncate_text(plain_text(...), 260)`), never RSS HTML.
    description: listDescription(episode.description) || null,
    play_position_seconds: episode.positionSeconds,
    ...(episode.userState ? { starred: Number(episode.userState.starred), completed: Number(episode.userState.completed),
      is_read: Number(episode.userState.isRead), in_library: Number(episode.userState.inLibrary) } : {}),
    last_played_at: episode.lastPlayedAt == null ? null : new Date(episode.lastPlayedAt * 1000).toISOString(),
    import_source_type: episode.audioOrigin === 'imported' ? 'local_upload' : videoID ? 'youtube' : 'rss',
    ...(episode.workspaceReady == null ? {} : { workspace_ready: episode.workspaceReady }),
    // Web lists 'missing' when no source transcript artifact exists.
    ...(episode.hasTranscript == null ? {} : { transcript_status: episode.hasTranscript ? 'succeeded' : 'missing' }),
    media: videoID ? { kind: 'youtube', source_url: episode.remoteAudioUrl, youtube_video_id: videoID } : { kind: 'audio', source_url: episode.remoteAudioUrl },
  };
}
