import { useMemo } from 'react';
import { EpisodeUnprocessedState } from '../../../../web/app/dashboard/episodes/[id]/episode-unprocessed-state';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import type { EpisodeMetadata } from '../library/episode-reader';
import { youtubeVideoID } from '../library/youtube-media';
import { shownotesHTML } from './shownotes-html';
import type { useDeviceEpisodeProcessing } from './use-device-episode-processing';

/** Web's unprocessed episode (processing call-to-action, progress and show notes) with the device's processing. */
export function DeviceEpisodeUnprocessed({ episode, transcriptReady, processing, seek, unlock }: {
  episode: EpisodeMetadata; transcriptReady: boolean; processing: ReturnType<typeof useDeviceEpisodeProcessing>;
  seek: (seconds: number) => void; unlock?: { cost: number; unlocking: boolean; onUnlock: () => void };
}) {
  const { text } = useLanguage();
  const rawShownotes = (episode as EpisodeMetadata & { descriptionHtml?: string | null }).descriptionHtml || episode.description;
  const html = useMemo(() => shownotesHTML(rawShownotes, document), [rawShownotes]);
  return <EpisodeUnprocessedState title={episode.title} description={episode.description} descriptionHtml={html}
    plainText={youtubeVideoID(episode.remoteAudioUrl) != null} duration={episode.durationSeconds ?? undefined} seek={seek}
    unlock={unlock} transcriptReady={transcriptReady} processingJob={processing.job} starting={processing.starting}
    completing={processing.completing} text={text}
    onRequestProcess={() => { void processing.request(); }} onRetry={() => { void processing.request(); }} />;
}
