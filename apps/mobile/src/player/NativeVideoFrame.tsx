import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import type { YouTubePlayerFrameProps } from '../../../../web/components/YouTubePlayerFrame';
import styles from '../../../../web/components/youtube-player-frame.module.css';
import type { useNativePlayer } from './use-native-player';
import { videoSurfaceGeometry } from './video-surface-geometry';
import { createSurfaceLayoutLoop } from './video-surface-loop';

/** Interactions that can move or cover the frame; each starts a short frame-by-frame burst. */
const WAKE_EVENTS = ['scroll', 'transitionrun', 'transitionend', 'animationstart', 'animationend', 'pointerdown', 'pointerup', 'touchmove', 'load', 'visibilitychange'] as const;
const WAKE_ATTRIBUTES = ['class', 'hidden', 'aria-hidden', 'open', 'data-state'];

export const NativeVideoPlayback = createContext<ReturnType<typeof useNativePlayer> | null>(null);
const surface = registerPlugin<{
  attach(value: { episodeID: number; videoID: string }): Promise<{ token: string }>;
  layout(value: { token: string } & ReturnType<typeof videoSurfaceGeometry>): Promise<void>;
  detach(value: { token: string }): Promise<void>;
}>('LintinVideoSurface');

/** Display-only AVPlayerLayer. React owns layout; the existing native engine owns
 * sound, clock, commands and background playback even while this view is absent. */
export function NativeVideoFrame({ videoId, title, active = true, sourceUrl }: YouTubePlayerFrameProps) {
  const playback = useContext(NativeVideoPlayback);
  const frame = useRef<HTMLDivElement>(null);
  const [surfaceError, setSurfaceError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const episodeID = playback?.state.episodeID;
  const status = playback?.state.status;
  useEffect(() => {
    const element = frame.current;
    if (!element || !active || !episodeID) return;
    let stopped = false;
    let token: string | undefined;
    let last = '';
    let sending = false;
    setSurfaceError(false);
    const fail = () => { if (!stopped) setSurfaceError(true); };
    // Measure only while something can move the frame; an idle player re-checks twice a second.
    const loop = createSurfaceLayoutLoop({
      tick: () => {
        if (stopped || !token) return false;
        if (sending) return true;
        const geometry = videoSurfaceGeometry(element);
        const signature = JSON.stringify(geometry);
        if (signature === last) return false;
        last = signature; sending = true;
        void surface.layout({ token, ...geometry }).catch(fail).finally(() => { sending = false; loop.wake(); });
        return true;
      },
      requestFrame: callback => requestAnimationFrame(callback),
      cancelFrame: handle => cancelAnimationFrame(handle as number),
      setTimer: (callback, milliseconds) => setTimeout(callback, milliseconds),
      clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => performance.now(),
    });
    const wake = () => {
      if (document.visibilityState === 'hidden') {
        loop.pause();
        return;
      }
      loop.wake();
    };
    const passive = { capture: true, passive: true } as const;
    // Scroll does not bubble; capturing at the document sees every scroll container.
    for (const name of WAKE_EVENTS) document.addEventListener(name, wake, passive);
    window.addEventListener('resize', wake);
    window.visualViewport?.addEventListener('resize', wake);
    window.visualViewport?.addEventListener('scroll', wake);
    // Overlays and expand/collapse change classes or state attributes; inline style ticks (progress) are ignored.
    const mutations = new MutationObserver(wake);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: WAKE_ATTRIBUTES });
    const resize = new ResizeObserver(wake);
    resize.observe(element);
    void surface.attach({ episodeID, videoID: videoId }).then(result => {
      token = result.token;
      if (stopped) { void surface.detach({ token }).catch(() => {}); return; }
      loop.start();
    }).catch(fail);
    return () => {
      stopped = true; loop.stop();
      for (const name of WAKE_EVENTS) document.removeEventListener(name, wake, passive);
      window.removeEventListener('resize', wake);
      window.visualViewport?.removeEventListener('resize', wake);
      window.visualViewport?.removeEventListener('scroll', wake);
      mutations.disconnect(); resize.disconnect();
      // Detach never pauses the engine. Late cleanup cannot remove a newer view.
      if (token) void surface.detach({ token }).catch(() => {});
    };
  }, [active, attempt, episodeID, videoId]);
  if (!active) return null;
  const failed = surfaceError || status === 'failed';
  const loading = status === 'loading' || status === 'buffering';
  return <div ref={frame} className="youtube-player-frame" data-video-id={videoId} data-state={failed ? 'error' : loading ? 'loading' : 'ready'}>
    <div className="youtube-player-host" role="button" tabIndex={0} aria-label={title}
      onClick={() => { void playback?.command(status === 'playing' ? 'pause' : 'resume'); }}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void playback?.command(status === 'playing' ? 'pause' : 'resume'); } }} />
    {loading && !failed ? <div className={styles.loading} role="status">正在加载视频…</div> : null}
    {failed ? <div className="youtube-player-error" role="alert">
      <span>{playback?.state.error ?? '视频画面无法加载，请重试。'}</span>
      <button type="button" className={styles.retry} onClick={() => { setAttempt(value => value + 1); if (episodeID) void playback?.play(episodeID); }}>重试</button>
      {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">在 YouTube 打开</a> : null}
    </div> : null}
  </div>;
}
