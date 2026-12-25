type LocalAudioElement = Pick<HTMLAudioElement, "currentTime" | "duration" | "paused" | "play" | "pause" | "load" | "removeAttribute"> & {
  src: string;
  autoplay?: boolean;
  preload?: string;
  playbackRate?: number;
  defaultPlaybackRate?: number;
  readyState?: number;
  seeking?: boolean;
  seekable?: Pick<TimeRanges, "length" | "start" | "end">;
};

const sources = new WeakMap<LocalAudioElement, { id: number; url: string; pendingSeek: number | null; issued: boolean; explicit: boolean }>();
export function audioEpisodeId(audio: LocalAudioElement): number | undefined { return sources.get(audio)?.id; }
export function hasLocalEpisodeSource(audio: LocalAudioElement, id: number, url: string): boolean {
  const source = sources.get(audio);
  return source?.id === id && source.url === url;
}
export function resumeAudioAt(audio: LocalAudioElement, seconds: number, explicit = false): number {
  const state = sources.get(audio);
  const target = Math.min(Number.isFinite(audio.duration) ? audio.duration : Number.MAX_SAFE_INTEGER,
    Math.max(0, Number.isFinite(seconds) ? seconds : 0));
  if (!state) return seekLocalAudio(audio, target);
  state.pendingSeek = target;
  state.issued = false;
  state.explicit = explicit;
  applyPendingAudioSeek(audio);
  return target;
}

export function audioEpisodePosition(audio: LocalAudioElement | null): { id: number; seconds: number } | null {
  const state = audio && sources.get(audio);
  // A deliberate scrub is durable intent, even if the user closes the tab before
  // the decoder emits seeked. Initialization's transient zero is never intent.
  if (audio && state?.explicit && state.pendingSeek !== null) return { id: state.id, seconds: state.pendingSeek };
  return audio && state && state.pendingSeek === null && !audio.seeking && (audio.readyState ?? 1) >= 1
    ? { id: state.id, seconds: audio.currentTime } : null;
}

/** Metadata alone does not promise a usable seek range, especially on iOS.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/seekable */
export function applyPendingAudioSeek(audio: LocalAudioElement, seeked = false): void {
  const state = sources.get(audio);
  if (!state || state.pendingSeek === null || (audio.readyState ?? 1) < 1) return;
  const target = Math.min(Number.isFinite(audio.duration) ? audio.duration : Number.MAX_SAFE_INTEGER, state.pendingSeek);
  if (audio.seeking) return;
  // A currentTime assignment can report the target before the decoder reaches it.
  // Only a completed seek acknowledges a nonzero target on a real media element.
  const settled = state.issued && (audio.readyState ?? 1) >= 2;
  if ((seeked || settled || !audio.seekable || target === 0) && Math.abs(audio.currentTime - target) < 0.25) {
    state.pendingSeek = null;
    return;
  }
  if (audio.seekable && target > 0 && !Array.from({ length: audio.seekable.length }, (_, i) => i)
    .some(i => audio.seekable!.start(i) <= target && audio.seekable!.end(i) >= target)) return;
  if (state.issued && !seeked && Math.abs(audio.currentTime - target) < 0.25) return;
  state.issued = true;
  try {
    seekLocalAudio(audio, target);
    // Minimal adapters used outside the DOM have no asynchronous seek lifecycle.
    if (!audio.seekable) state.pendingSeek = null;
  } catch {
    // A range can disappear during source selection. Retry on media readiness;
    // pendingSeek continues to block an initial/stale position from being saved.
    state.issued = false;
  }
}

export function releaseLocalAudioForVideo(audio: LocalAudioElement): void {
  sources.delete(audio);
  audio.autoplay = false;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

export function loadLocalEpisodeAudio(
  audio: LocalAudioElement,
  episodeId: number,
  startSeconds: number,
  sourceUrl: (episodeId: number) => string,
  onPlayRejected: () => void,
  onPlayResult?: (result: "pending" | "fulfilled" | "rejected", error?: unknown) => void,
): void {
  prepareLocalEpisodeAudio(audio, episodeId, startSeconds, sourceUrl, true);
  playLocalAudio(audio, onPlayRejected, onPlayResult);
}

export function prepareLocalEpisodeAudio(
  audio: LocalAudioElement,
  episodeId: number,
  startSeconds: number,
  sourceUrl: (episodeId: number) => string,
  autoplay = false,
): void {
  // Only a play/queue intent arms browser-managed start when the new source is
  // ready. Restoring a saved paused card must never enable automatic playback.
  // https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/autoplay
  audio.autoplay = autoplay;
  audio.preload = autoplay ? "auto" : "metadata";
  const url = sourceUrl(episodeId);
  const previous = sources.get(audio);
  const sameSource = previous?.id === episodeId && previous.url === url;
  if (sameSource && previous.pendingSeek === null && !audio.seeking && Math.abs(audio.currentTime - startSeconds) < 0.25) return;
  sources.set(audio, { id: episodeId, url, pendingSeek: Math.max(0, startSeconds), issued: false, explicit: false });
  if (!sameSource) {
    // load() restores playbackRate from defaultPlaybackRate. Keep the listener's
    // chosen speed when explicitly loading the next resource.
    if (typeof audio.playbackRate === "number" && Number.isFinite(audio.playbackRate) && audio.playbackRate > 0) {
      audio.defaultPlaybackRate = audio.playbackRate;
    }
    audio.src = url;
    // Explicitly start source selection in a hidden document. Do this before
    // play(), because load() aborts promises for the previous media resource.
    // https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/load
    audio.load();
  }
  // A new src may briefly retain the previous resource's readyState/duration.
  if (sameSource || !audio.seekable) applyPendingAudioSeek(audio);
}

export function playLocalAudio(audio: LocalAudioElement, onPlayRejected: () => void,
  onPlayResult?: (result: "pending" | "fulfilled" | "rejected", error?: unknown) => void): void {
  audio.autoplay = true;
  audio.preload = "auto";
  const source = sources.get(audio);
  const observe = (result: "pending" | "fulfilled" | "rejected", error?: unknown) => {
    try { onPlayResult?.(result, error); } catch { /* Diagnostics cannot change playback. */ }
  };
  observe("pending");
  void audio.play().then(() => observe("fulfilled"), error => {
    observe("rejected", error);
    // A previous source's aborted play promise must not stop the new episode's
    // UI or report its failure after that episode is already playing.
    if (sources.get(audio) === source && audio.paused) onPlayRejected();
  });
}

export function seekLocalAudio(audio: LocalAudioElement, seconds: number): number {
  const duration = Number.isFinite(audio.duration) ? audio.duration : Number.MAX_SAFE_INTEGER;
  audio.currentTime = Math.min(duration, Math.max(0, seconds));
  return audio.currentTime;
}

export function toggleLocalAudio(
  audio: LocalAudioElement,
  pauseOtherMedia: () => void,
  onPlayRejected: () => void,
): void {
  if (audio.paused) {
    pauseOtherMedia();
    playLocalAudio(audio, onPlayRejected);
  } else {
    audio.autoplay = false;
    audio.pause();
  }
}
