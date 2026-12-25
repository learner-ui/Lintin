import type { PodcastDetailData } from "./podcast-detail-types";

const MAX_PODCASTS = 8;
const MAX_AGE_MS = 30_000;
const MAX_WARM = 4;
const WARM_TTL_MS = 5_000;
const entries = new Map<string, { detail: PodcastDetailData; savedAt: number }>();
const warmEntries = new Map<string, { promise: Promise<PodcastDetailData>; startedAt: number }>();

export function readPodcastDetailCache(id: number, now = Date.now(), scope = "local"): PodcastDetailData | null {
  const key = `${scope}:${id}`;
  const entry = entries.get(key);
  if (!entry || now - entry.savedAt >= MAX_AGE_MS) {
    entries.delete(key);
    return null;
  }
  return entry.detail;
}

export function rememberPodcastDetail(detail: PodcastDetailData, now = Date.now(), scope = "local") {
  const key = `${scope}:${detail.id}`;
  entries.delete(key);
  entries.set(key, { detail, savedAt: now });
  while (entries.size > MAX_PODCASTS) entries.delete(entries.keys().next().value!);
}

export function updatePodcastDetailSnapshot(detail: PodcastDetailData, scope = "local") {
  const key = `${scope}:${detail.id}`;
  const entry = entries.get(key);
  if (entry) entries.set(key, { ...entry, detail });
}

export function warmPodcastDetail(
  id: number,
  load: () => Promise<PodcastDetailData>,
  now?: number,
  scope = "local",
): Promise<PodcastDetailData> | null {
  const startedAt = now ?? Date.now();
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  if (readPodcastDetailCache(id, startedAt, scope)) return null;
  const key = `${scope}:${id}`;
  const existing = warmEntries.get(key);
  if (existing && startedAt - existing.startedAt < WARM_TTL_MS) return existing.promise;
  warmEntries.delete(key);
  const promise = Promise.resolve().then(load).then((detail) => {
    rememberPodcastDetail(detail, now ?? Date.now(), scope);
    return detail;
  });
  promise.catch(() => {
    if (warmEntries.get(key)?.promise === promise) warmEntries.delete(key);
  });
  warmEntries.set(key, { promise, startedAt });
  while (warmEntries.size > MAX_WARM) warmEntries.delete(warmEntries.keys().next().value!);
  return promise;
}

export function consumeWarmPodcastDetail(id: number, now = Date.now(), scope = "local"): Promise<PodcastDetailData> | null {
  const key = `${scope}:${id}`;
  const entry = warmEntries.get(key);
  warmEntries.delete(key);
  if (!entry || now - entry.startedAt >= WARM_TTL_MS) return null;
  return entry.promise;
}

export function clearPodcastDetailCache() {
  entries.clear();
  warmEntries.clear();
}
