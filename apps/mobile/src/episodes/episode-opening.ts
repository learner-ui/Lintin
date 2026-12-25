import type { EpisodeMetadata } from '../library/episode-reader.ts';
import { episodeMedia, episodePresentation } from '../library/catalog.ts';

/** Only the header/action projection: absence of Native AI is not a fake full EpisodeDetail. */
export function episodeOpening(episode: EpisodeMetadata, queued: boolean) {
  if (!episode.podcastID || !episode.userState) throw new Error('单集元数据不完整，请重新读取。');
  const presentation = episodePresentation(episode);
  const media = episodeMedia(episode);
  return {
    title: episode.title,
    episode: { id: episode.id, podcast_id: episode.podcastID, title: episode.title,
      podcast_title: episode.podcastTitle, episode_image_url: episode.artworkUrl,
      episode_url: episode.webpageURL ?? undefined,
      podcast_image_url: episode.podcastArtworkUrl ?? undefined, published_at: episode.publishedAt ?? '',
      duration_seconds: episode.durationSeconds ?? undefined,
      description: episode.description ?? undefined,
      description_html: (episode as EpisodeMetadata & { descriptionHtml?: string | null }).descriptionHtml ?? undefined },
    navigation: episode.navigation,
    // Web `EpisodeDetail.media`: YouTube episodes carry their video id (header mark, play icon, plain shownotes).
    media: media?.kind === 'youtube' ? { kind: 'youtube' as const, youtube_video_id: media.youtubeVideoId } : { kind: 'audio' as const },
    state: { starred: Number(episode.userState.starred), completed: Number(episode.userState.completed),
      is_read: Number(episode.userState.isRead), in_library: Number(episode.userState.inLibrary),
      queued: Number(queued), play_position_seconds: episode.positionSeconds },
    // Opening state only: the workspace overlays live readiness (AI bundle + source transcript). Audio is independent.
    quality: { workspace_ready: false, can_stream: presentation.canPlay,
      audio_source: episode.hasLocalAudio ? 'local' as const : presentation.canPlay ? 'remote' as const : 'missing' as const },
  };
}
