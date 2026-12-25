"use client";

import { createContext, useContext, useEffect, useRef, useState, type ComponentType } from "react";
import type { PlayerMediaCommand } from "../features/player/player-types";
import styles from "./youtube-player-frame.module.css";

export type { PlayerMediaCommand } from "../features/player/player-types";

type YouTubePlayerState = -1 | 0 | 1 | 2 | 3 | 5;

type YouTubePlayerInstance = {
  destroy: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  pauseVideo: () => void;
  playVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
};

type YouTubePlayerEvent = {
  target: YouTubePlayerInstance;
  data: YouTubePlayerState;
};

type YouTubeNamespace = {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      host?: string;
      playerVars: Record<string, string | number>;
      events: {
        onReady: (event: YouTubePlayerEvent) => void;
        onStateChange: (event: YouTubePlayerEvent) => void;
        onError: () => void;
        onAutoplayBlocked: () => void;
      };
    },
  ) => YouTubePlayerInstance;
  PlayerState: {
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
  };
};

declare global {
  interface Window {
    YT?: YouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<YouTubeNamespace> | null = null;

function loadYouTubeApi(): Promise<YouTubeNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;
  youtubeApiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    let script = document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    const fail = () => {
      window.clearTimeout(timer);
      script?.removeEventListener("error", fail);
      script?.remove();
      window.onYouTubeIframeAPIReady = previousReady;
      reject(new Error("YouTube iframe API failed to load"));
    };
    const timer = window.setTimeout(fail, 30_000);
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timer);
      script?.removeEventListener("error", fail);
      previousReady?.();
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube iframe API loaded without a Player constructor"));
    };
    if (!script) {
      script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener("error", fail, { once: true });
  }).catch((error: unknown) => {
    youtubeApiPromise = null;
    throw error;
  });
  return youtubeApiPromise;
}

export type YouTubePlayerFrameProps = {
  videoId: string;
  title: string;
  currentTime: number;
  playing: boolean;
  command: PlayerMediaCommand | null;
  active?: boolean;
  sourceUrl?: string | null;
  onCurrentTime: (seconds: number) => void;
  onDuration: (seconds: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onEnded: () => void;
};

/** Native hosts can attach their existing media engine inside the same frame. */
export const YouTubeSurfaceAdapter = createContext<{ Frame: ComponentType<YouTubePlayerFrameProps> }>({ Frame: EmbeddedYouTubePlayerFrame });

export function YouTubePlayerFrame(props: YouTubePlayerFrameProps) {
  const { Frame } = useContext(YouTubeSurfaceAdapter);
  return <Frame {...props} />;
}

function EmbeddedYouTubePlayerFrame({
  videoId,
  title,
  currentTime,
  playing,
  command,
  active = true,
  sourceUrl,
  onCurrentTime,
  onDuration,
  onPlayingChange,
  onEnded,
}: YouTubePlayerFrameProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayerInstance | null>(null);
  const commandIdRef = useRef(0);
  const latestCommandRef = useRef(command);
  const initialTimeRef = useRef(currentTime);
  const initialPlayingRef = useRef(playing);
  const callbacksRef = useRef({ onCurrentTime, onDuration, onPlayingChange, onEnded });
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    latestCommandRef.current = command;
  }, [command]);

  useEffect(() => {
    callbacksRef.current = { onCurrentTime, onDuration, onPlayingChange, onEnded };
    initialTimeRef.current = currentTime;
    initialPlayingRef.current = playing;
  }, [currentTime, onCurrentTime, onDuration, onEnded, onPlayingChange, playing]);

  useEffect(() => {
    const frame = frameRef.current;
    const mount = mountRef.current;
    if (!frame || !mount || !active) return;
    let cancelled = false;
    // Previous-video commands must not replay when this instance becomes ready.
    commandIdRef.current = latestCommandRef.current?.id ?? 0;
    let player: YouTubePlayerInstance | null = null;
    let readyTimer: number | undefined;
    const fail = () => {
      if (cancelled) return;
      window.clearTimeout(readyTimer);
      setFailed(true);
      callbacksRef.current.onPlayingChange(false);
    };
    setFailed(false);
    setReady(false);
    setBlocked(false);
    // YouTube replaces its target node. Keep React's host stable across retries.
    const targetNode = document.createElement("div");
    mount.replaceChildren(targetNode);
    void loadYouTubeApi()
      .then((YT) => {
        if (cancelled || !frame.isConnected) return;
        readyTimer = window.setTimeout(fail, 30_000);
        player = new YT.Player(targetNode, {
          videoId,
          host: "https://www.youtube-nocookie.com",
          playerVars: {
            autoplay: 0,
            controls: 1,
            enablejsapi: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: ({ target }) => {
              if (cancelled) return;
              window.clearTimeout(readyTimer);
              setReady(true);
              setFailed(false);
              const iframe = frame.querySelector("iframe");
              if (iframe) {
                iframe.title = title;
                iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
                iframe.setAttribute("allowfullscreen", "");
              }
              const duration = target.getDuration();
              if (Number.isFinite(duration) && duration > 0) callbacksRef.current.onDuration(duration);
              if (initialTimeRef.current > 0) target.seekTo(initialTimeRef.current, true);
              if (initialPlayingRef.current) target.playVideo();
            },
            onStateChange: ({ target, data }) => {
              if (cancelled) return;
              const seconds = target.getCurrentTime();
              if (Number.isFinite(seconds)) callbacksRef.current.onCurrentTime(seconds);
              if (data === YT.PlayerState.PLAYING) {
                setBlocked(false);
                callbacksRef.current.onPlayingChange(true);
              }
              else if (data === YT.PlayerState.PAUSED) callbacksRef.current.onPlayingChange(false);
              else if (data === YT.PlayerState.ENDED) {
                callbacksRef.current.onPlayingChange(false);
                callbacksRef.current.onEnded();
              }
            },
            onAutoplayBlocked: () => {
              if (cancelled) return;
              setBlocked(true);
              callbacksRef.current.onPlayingChange(false);
            },
            onError: fail,
          },
        });
        playerRef.current = player;
      })
      .catch(fail);
    return () => {
      cancelled = true;
      window.clearTimeout(readyTimer);
      player?.destroy();
      if (playerRef.current === player) playerRef.current = null;
      mount.replaceChildren();
    };
  }, [active, attempt, title, videoId]);

  useEffect(() => {
    if (!active || !ready || failed || !command || command.id <= commandIdRef.current) return;
    const player = playerRef.current;
    if (!player || typeof player.playVideo !== "function") return;
    commandIdRef.current = command.id;
    if (command.action === "play") {
      if (command.seconds != null) player.seekTo(Math.max(0, command.seconds), true);
      player.playVideo();
    }
    else if (command.action === "pause") player.pauseVideo();
    else player.seekTo(Math.max(0, command.seconds || 0), true);
  }, [active, command, failed, ready]);

  useEffect(() => {
    if (!active || !playing) return;
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      const seconds = typeof player?.getCurrentTime === "function" ? player.getCurrentTime() : null;
      if (seconds != null && Number.isFinite(seconds)) callbacksRef.current.onCurrentTime(seconds);
    }, 250);
    return () => window.clearInterval(timer);
  }, [active, playing]);

  if (!active) return null;

  return (
    <div ref={frameRef} className="youtube-player-frame" data-video-id={videoId} data-state={failed ? "error" : !ready ? "loading" : blocked ? "blocked" : "ready"}>
      <div ref={mountRef} className="youtube-player-host" />
      {!failed && !ready ? <div className={styles.loading} role="status">正在加载视频…</div> : null}
      {!failed && blocked ? <button className={styles.play} type="button" onClick={() => playerRef.current?.playVideo()}>点击播放视频</button> : null}
      {failed ? (
        <div className="youtube-player-error" role="alert">
          <span>无法在此页面播放这段 YouTube 视频。</span>
          <button type="button" className={styles.retry} onClick={() => setAttempt(value => value + 1)}>重试</button>
          {sourceUrl ? <a href={sourceUrl} target="_blank" rel="noreferrer">在 YouTube 打开</a> : null}
        </div>
      ) : null}
    </div>
  );
}
