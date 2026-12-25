import type { EpisodeDetail } from "./episode-types";

const MAX_EPISODES = 4;
const MAX_AGE_MS = 300_000;
const MAX_WARM = 4;
const WARM_TTL_MS = 5_000;
const entries = new Map<string, { detail: EpisodeDetail; savedAt: number }>();
const warmEntries = new Map<string, { promise: Promise<EpisodeDetail>; startedAt: number }>();

// Memory-only content, authorized before rendering. Personal state comes from
// the small state endpoint on every visit; playback never resumes from this cache.
export function readEpisodeWorkspaceCache(id: number, now = Date.now(), scope = "local"): EpisodeDetail | null {
  const key = `${scope}:${id}`;
  const entry = entries.get(key);
  if (!entry || now - entry.savedAt >= MAX_AGE_MS) {
    entries.delete(key);
    return null;
  }
  return entry.detail;
}

export function rememberEpisodeWorkspace(detail: EpisodeDetail, now = Date.now(), scope = "local") {
  const key = `${scope}:${detail.episode.id}`;
  entries.delete(key);
  if (!detail.quality.workspace_ready) return;
  entries.set(key, { detail, savedAt: now });
  while (entries.size > MAX_EPISODES) entries.delete(entries.keys().next().value!);
}

export function forgetEpisodeWorkspace(id: number, scope = "local") {
  const key = `${scope}:${id}`;
  entries.delete(key);
  warmEntries.delete(key);
}

export function clearEpisodeWorkspaceCache() {
  entries.clear();
  warmEntries.clear();
}

export function warmEpisodeWorkspace(
  id: number,
  load: () => Promise<EpisodeDetail>,
  now?: number,
  scope = "local",
): Promise<EpisodeDetail> | null {
  const startedAt = now ?? Date.now();
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  if (readEpisodeWorkspaceCache(id, startedAt, scope)) return null;
  const key = `${scope}:${id}`;
  const existing = warmEntries.get(key);
  if (existing && startedAt - existing.startedAt < WARM_TTL_MS) return existing.promise;
  warmEntries.delete(key);
  const promise = Promise.resolve().then(load).then((detail) => {
    rememberEpisodeWorkspace(detail, now ?? Date.now(), scope);
    return detail;
  });
  // Prevent unhandled-rejection noise if navigation is cancelled before mount consumes it;
  // drop failed warm promises so the workspace mount performs its normal error-reporting read.
  promise.catch(() => {
    if (warmEntries.get(key)?.promise === promise) warmEntries.delete(key);
  });
  warmEntries.set(key, { promise, startedAt });
  while (warmEntries.size > MAX_WARM) warmEntries.delete(warmEntries.keys().next().value!);
  return promise;
}

export function consumeWarmEpisodeWorkspace(id: number, now = Date.now(), scope = "local"): Promise<EpisodeDetail> | null {
  const key = `${scope}:${id}`;
  const entry = warmEntries.get(key);
  warmEntries.delete(key);
  if (!entry || now - entry.startedAt >= WARM_TTL_MS) return null;
  return entry.promise;
}

// State edits and deferred related content update the display snapshot without
// renewing the server response's freshness window.
export function updateEpisodeWorkspaceSnapshot(detail: EpisodeDetail, scope = "local") {
  const key = `${scope}:${detail.episode.id}`;
  const entry = entries.get(key);
  if (!detail.quality.workspace_ready) entries.delete(key);
  else if (entry) entries.set(key, { ...entry, detail });
}
