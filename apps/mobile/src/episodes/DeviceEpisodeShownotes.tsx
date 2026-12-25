import { useMemo } from 'react';
import { EpisodeShownotes } from '../../../../web/app/dashboard/episodes/[id]/episode-shownotes';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import type { EpisodeMetadata } from '../library/episode-reader';
import { shownotesHTML } from './shownotes-html';
import { youtubeVideoID } from '../library/youtube-media';

/** Same publisher prose and chapter controls as Web; source HTML is untrusted. */
export function DeviceEpisodeShownotes({ episode, seek, unprocessed = true }: { episode: EpisodeMetadata; seek: (seconds: number) => void; unprocessed?: boolean }) {
  const { text } = useLanguage();
  const rawShownotes = (episode as EpisodeMetadata & { descriptionHtml?: string | null }).descriptionHtml || episode.description;
  const html = useMemo(() => shownotesHTML(rawShownotes, document), [rawShownotes]);
  // Web: a YouTube description is plain text (`plainText={detail.media.kind === "youtube"}`).
  const content = <EpisodeShownotes title={episode.title} description={episode.description} descriptionHtml={html}
    plainText={youtubeVideoID(episode.remoteAudioUrl) != null} duration={episode.durationSeconds ?? undefined} seek={seek} text={text} />;
  return unprocessed ? <div className="episode-unprocessed">{content}</div> : content;
}
