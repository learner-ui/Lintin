import type { AudioOutputStatus } from "./media-volume";

type Phase = "ended" | "advance_ready" | "play_requested" | "play_resolved" | "play_rejected"
  | "loadedmetadata" | "canplay" | "playing" | "waiting" | "stalled" | "error"
  | "first_progress" | "after_5s" | "foreground" | "pause" | "cancelled" | "advance_failed";
export type PlayResult = "pending" | "fulfilled" | "rejected";
export type PlaybackDiagnostic = {
  attempt_id: string; phase: Phase; elapsed_ms: number; visibility: "visible" | "hidden" | "unknown";
  ready_state: number; network_state: number; paused: boolean; position_seconds: number;
  duration_seconds: number | null; media_error: number | null;
  play_result: PlayResult | "not_called";
  error_name: "none" | "NotAllowedError" | "AbortError" | "NotSupportedError" | "Other";
  context_state: "none" | "running" | "suspended" | "interrupted" | "closed" | "unknown";
  session_type: "auto" | "playback" | "other" | "unsupported";
  session_state: "active" | "inactive" | "interrupted" | "unknown" | "unsupported";
  source_kind: "direct" | "relay" | "blob" | "none";
  browser: "safari" | "chrome" | "wechat" | "other"; ios_major: number | null;
  display_mode: "browser" | "standalone" | "unknown";
  muted: boolean; volume: number;
  media_session_state: "none" | "paused" | "playing" | "unsupported";
};

function member<T extends string>(value: string, choices: readonly T[], fallback: T): T {
  return choices.includes(value as T) ? value as T : fallback;
}
function finite(value: number) { return Number.isFinite(value) ? Math.max(0, Math.min(value, 86_400_000)) : 0; }

export function playbackDiagnostic(
  audio: HTMLAudioElement, output: AudioOutputStatus, attempt: string, phase: Phase,
  elapsed: number, visibility: string, userAgent: string,
  result: PlayResult | "not_called", errorName = "none",
): PlaybackDiagnostic {
  let source: PlaybackDiagnostic["source_kind"] = "none";
  if (audio.src.startsWith("blob:")) source = "blob";
  else if (audio.src) {
    try { source = new URL(audio.src).searchParams.get("stream") === "1" ? "relay" : "direct"; }
    catch { source = "none"; }
  }
  return {
    attempt_id: attempt, phase, elapsed_ms: finite(elapsed),
    visibility: member(visibility, ["visible", "hidden", "unknown"], "unknown"),
    ready_state: audio.readyState, network_state: audio.networkState, paused: audio.paused,
    position_seconds: finite(audio.currentTime), duration_seconds: Number.isFinite(audio.duration) ? finite(audio.duration) : null,
    media_error: audio.error?.code ?? null, play_result: result,
    error_name: member(errorName, ["none", "NotAllowedError", "AbortError", "NotSupportedError", "Other"], "Other"),
    context_state: member(output.contextState, ["none", "running", "suspended", "interrupted", "closed", "unknown"], "unknown"),
    session_type: member(output.sessionType, ["auto", "playback", "other", "unsupported"], "other"),
    session_state: member(output.sessionState, ["active", "inactive", "interrupted", "unknown", "unsupported"], "unknown"),
    source_kind: source,
    browser: /MicroMessenger/.test(userAgent) ? "wechat" : /Chrome|CriOS/.test(userAgent) ? "chrome" : /Safari/.test(userAgent) ? "safari" : "other",
    ios_major: Number(userAgent.match(/(?:iPhone|CPU) OS (\d+)/)?.[1]) || null,
    display_mode: typeof window === "undefined" ? "unknown"
      : (navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia("(display-mode: standalone)").matches ? "standalone" : "browser",
    muted: Boolean(audio.muted), volume: Number.isFinite(audio.volume) ? audio.volume : 1,
    media_session_state: typeof navigator === "undefined" ? "unsupported"
      : member(navigator.mediaSession?.playbackState ?? "unsupported", ["none", "paused", "playing", "unsupported"], "unsupported"),
  };
}

let transportWarning = false;
function send(event: PlaybackDiagnostic) {
  // Operational metadata goes only to this app, never a third-party collector.
  // No retries and no auth-expiry event: diagnosis cannot control playback/login.
  void fetch("/api/playback/diagnostics", { method: "POST", keepalive: true,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(event),
  }).then(response => {
    if (!response.ok && response.status !== 401) throw Error("diagnostic request rejected");
  }).catch(() => {
    if (!transportWarning) { transportWarning = true; console.warn("Playback diagnostic delivery unavailable"); }
  });
}

/** One bounded trace per real automatic transition. Nothing is persisted in the browser. */
export function tracePlaybackTransition(audio: HTMLAudioElement, attempt: string,
  output: () => AudioOutputStatus, sink: (event: PlaybackDiagnostic) => void = send) {
  const start = performance.now();
  const seen = new Set<Phase>();
  let result: PlayResult | "not_called" = "not_called", errorName = "none", closed = false;
  let progressOrigin: number | null = null;
  const mark = (phase: Phase) => {
    if (closed || seen.has(phase)) return;
    seen.add(phase);
    try { sink(playbackDiagnostic(audio, output(), attempt, phase, performance.now() - start,
      document.visibilityState, navigator.userAgent, result, errorName)); }
    catch { /* Diagnostics are best effort and cannot interrupt playback. */ }
  };
  const listeners = new Map<string, EventListener>();
  for (const phase of ["loadedmetadata", "canplay", "playing", "waiting", "stalled", "error", "pause"] as const) {
    const listener = () => mark(phase); listeners.set(phase, listener); audio.addEventListener(phase, listener);
  }
  const resetProgress = () => { progressOrigin = audio.currentTime; };
  const progress = () => {
    if (result !== "fulfilled" || audio.paused || audio.seeking || audio.readyState < 2) return;
    if (progressOrigin === null) { resetProgress(); return; }
    if (audio.currentTime - progressOrigin > 0.1) mark("first_progress");
  };
  const visible = () => { if (document.visibilityState === "visible") mark("foreground"); };
  audio.addEventListener("timeupdate", progress);
  audio.addEventListener("seeked", resetProgress);
  document.addEventListener("visibilitychange", visible);
  const timer = setTimeout(() => mark("after_5s"), 5000);
  mark("ended");
  return {
    mark,
    playResult(next: PlayResult, error?: unknown) {
      result = next;
      if (next === "fulfilled") resetProgress();
      errorName = error && typeof error === "object" && "name" in error ? String(error.name) : "none";
      mark(next === "pending" ? "play_requested" : next === "fulfilled" ? "play_resolved" : "play_rejected");
    },
    dispose() {
      if (closed) return;
      mark("cancelled"); closed = true; clearTimeout(timer);
      for (const [event, listener] of listeners) audio.removeEventListener(event, listener);
      audio.removeEventListener("timeupdate", progress);
      audio.removeEventListener("seeked", resetProgress);
      document.removeEventListener("visibilitychange", visible);
    },
  };
}
