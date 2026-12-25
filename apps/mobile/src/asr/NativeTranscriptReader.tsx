import { memo, useCallback, useSyncExternalStore } from 'react';
import { TranscriptReader } from '../../../../web/app/dashboard/episodes/[id]/transcript-reader';
import { findActiveTranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-dom';
import { useTranscriptOffset } from '../../../../web/app/dashboard/episodes/[id]/transcript/use-transcript-offset';
import '../../../../web/app/episode-transcript.css';
import type { useTranscriptDocument } from './use-transcript-document';
import type { TranscriptLocateTarget, TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types';
import type { TranscriptHighlightActions } from '../../../../web/app/dashboard/episodes/[id]/transcript-highlight-dialog';
import { shareClipImage } from '../clips/native-clips';
import type { MobilePlayerClockStore } from '../player/mobile-player-clock';
import type { EpisodeTranslationDisplayMode } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { TranscriptDisplayLanguage } from '../../../../web/lib/transcript-blocks';

const NOOP_SUBSCRIBE = () => () => undefined;

export type TranscriptLiveClockBinding = {
  clock: MobilePlayerClockStore;
  episodeID: number;
  isCurrent: boolean;
  fallbackTime: number;
};

// Never fall back to copying a capacitor:// or loopback address as a public link: the card file carries no URL.
export const nativeHighlightActions: TranscriptHighlightActions = {
  copyLink: async () => { throw new Error('本机逐字稿没有公开分享链接。'); },
  canCopyLink: false,
  download: (_card, png) => shareClipImage(png),
};

function quantizeTimeToSentence(
  sentences: readonly TranscriptSentence[] | null,
  rawTime: number,
  offset: number,
): number {
  if (!sentences || !sentences.length || rawTime < 0) return -1;
  const matched = findActiveTranscriptSentence(sentences, rawTime - offset);
  if (!matched) {
    const firstStart = sentences[0].start_seconds + offset;
    return rawTime < firstStart ? firstStart - 1 : -1;
  }
  return matched.start_seconds + offset;
}

function useQuantizedTranscriptTime(
  sentences: readonly TranscriptSentence[] | null,
  timed: boolean,
  staticActiveTime: number,
  liveClock?: TranscriptLiveClockBinding,
): number {
  const { offset } = useTranscriptOffset();
  const subscribeLive = Boolean(timed && liveClock?.isCurrent && sentences && sentences.length > 0);
  return useSyncExternalStore(
    subscribeLive && liveClock ? liveClock.clock.subscribe : NOOP_SUBSCRIBE,
    () => {
      if (!timed) return -1;
      if (!liveClock) return quantizeTimeToSentence(sentences, staticActiveTime, offset);
      const snap = liveClock.clock.getSnapshot();
      const rawTime = liveClock.isCurrent && snap.episodeID === liveClock.episodeID
        ? snap.position
        : liveClock.fallbackTime;
      return quantizeTimeToSentence(sentences, rawTime, offset);
    },
    () => -1,
  );
}

/** Mount with the transcript task/revision as key so selection and reads never span generations. */
export const NativeTranscriptReader = memo(function NativeTranscriptReader({
  document,
  createClip,
  onPlay,
  episodeTitle,
  podcastTitle,
  podcastImageUrl,
  activeTime,
  liveClock,
  playing,
  onMessage,
  locateTarget,
  onLocateConsumed,
  following,
  onFollowingChange,
  variant = 'page',
  translations,
  translationMode = 'hidden',
  translationLanguage = null,
}: {
  document: ReturnType<typeof useTranscriptDocument>; onPlay: (seconds: number) => void; episodeTitle: string;
  createClip: (sentence: TranscriptSentence, contextual?: boolean) => Promise<void>;
  podcastTitle?: string; podcastImageUrl?: string | null; activeTime: number; playing: boolean;
  liveClock?: TranscriptLiveClockBinding;
  onMessage: (message: string) => void;
  locateTarget: TranscriptLocateTarget | null; onLocateConsumed: (requestId: number) => void;
  following: boolean; onFollowingChange: (value: boolean) => void;
  variant?: 'page' | 'panel';
  /** Web projection: sentence translations keyed by segment index; translation-only groups by the target language. */
  translations?: Map<string, string>; translationMode?: EpisodeTranslationDisplayMode; translationLanguage?: string | null;
}) {
  const { sentences, error, retry, displayLanguage, timingStatus } = document;
  const timed = timingStatus !== 'unavailable';
  const effectiveActiveTime = useQuantizedTranscriptTime(sentences, timed, activeTime, liveClock);
  const handleSeek = useCallback((seconds?: number | null) => {
    if (seconds != null) onPlay(seconds);
  }, [onPlay]);

  if (error) return <div role="alert"><p>{error}</p><button onClick={retry}>重试正文</button></div>;
  if (!sentences) return <p role="status">正在读取完整逐字稿…</p>;
  if (!sentences.length) return <p role="status">转录已保存，没有可识别的文字。</p>;
  return <>{!timed && <p role="status">暂时无法可靠恢复这份逐字稿的逐句时间，同步高亮已暂停。</p>}
    <TranscriptReader variant={variant} sentences={sentences} activeTime={effectiveActiveTime} playing={playing}
      episodeTitle={episodeTitle} podcastTitle={podcastTitle} podcastImageUrl={podcastImageUrl}
      displayLanguage={translationMode === 'translation_only' && translationLanguage ? translationLanguage as TranscriptDisplayLanguage : displayLanguage}
      translations={translations} translationMode={translationMode}
      seek={handleSeek}
      createClip={createClip} onMessage={onMessage}
      followPlayback={timed && following} onFollowPlaybackChange={onFollowingChange} locateTarget={locateTarget} onLocateConsumed={onLocateConsumed}
      highlightActions={nativeHighlightActions} /></>;
});
