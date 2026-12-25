import type { EpisodeListItem } from "../components/EpisodeCard";
import type { Podcast } from "../components/PodcastCard";
import type { HomeDiscoveryResponse } from "./discovery";
import type { PublicHomeResponse } from "./public-view";

export type HomePodcast = Podcast & {
  latest_published_at?: string | null;
  following?: boolean | number;
};

export type HomeResource = "podcasts" | "episodes" | "discovery";

/**
 * Guest home (ADR 0001 游客预览): one public read; personal rails stay empty and
 * the discovery payload carries the featured-sample shelf.
 */
export async function loadGuestHomeData({
  request,
  signal,
}: {
  request: HomeApiRequest;
  signal?: AbortSignal;
}): Promise<HomeDataLoadResult> {
  const discovery = await request<PublicHomeResponse>("/api/public/home", { signal });
  return { podcasts: [], episodes: [], discovery, failures: [] };
}

export type HomeApiRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export type HomeDataLoadResult = {
  podcasts: HomePodcast[] | null;
  episodes: EpisodeListItem[] | null;
  discovery: HomeDiscoveryResponse | null;
  failures: HomeResourceFailure[];
};

export function mergeHomeData(next: HomeDataLoadResult, previous?: HomeDataLoadResult): HomeDataLoadResult {
  return {
    ...next,
    podcasts: next.podcasts ?? previous?.podcasts ?? null,
    episodes: next.episodes ?? previous?.episodes ?? null,
    discovery: next.discovery ?? previous?.discovery ?? null,
  };
}

export type HomeResourceFailure = {
  resource: HomeResource;
  error: unknown;
};

export type HomeDataLoadOptions = {
  request: HomeApiRequest;
  signal?: AbortSignal;
  maxAttempts?: number;
  retryDelayMs?: number;
};

const DEFAULT_MAX_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 300;

/**
 * Load the independent Home data sources without letting one transient outage
 * blank the other rails. The caller owns the AbortController lifecycle.
 */
export async function loadHomeData({
  request,
  signal,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
}: HomeDataLoadOptions): Promise<HomeDataLoadResult> {
  const attempts = Number.isFinite(maxAttempts)
    ? Math.max(1, Math.floor(maxAttempts))
    : DEFAULT_MAX_ATTEMPTS;
  const delay = Number.isFinite(retryDelayMs)
    ? Math.max(0, retryDelayMs)
    : DEFAULT_RETRY_DELAY_MS;
  const [podcastResult, episodeResult, discoveryResult] = await Promise.allSettled([
    requestWithRetry<HomePodcast[]>(request, "/api/podcasts", { signal, attempts, delay }),
    requestWithRetry<EpisodeListItem[]>(request, "/api/episodes?state=updates&sort=newest&limit=12", { signal, attempts, delay }),
    requestWithRetry<HomeDiscoveryResponse>(request, "/api/discovery/home", { signal, attempts, delay }),
  ]);

  throwIfAborted(signal);

  const failures: HomeResourceFailure[] = [];
  const podcasts = settledValue<HomePodcast[]>(podcastResult, "podcasts", failures);
  const episodes = settledValue<EpisodeListItem[]>(episodeResult, "episodes", failures);
  const discovery = settledValue<HomeDiscoveryResponse>(discoveryResult, "discovery", failures);
  return { podcasts, episodes, discovery, failures };
}

async function requestWithRetry<T>(
  request: HomeApiRequest,
  path: string,
  options: { signal?: AbortSignal; attempts: number; delay: number },
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    throwIfAborted(options.signal);
    try {
      return await request<T>(path, { signal: options.signal });
    } catch (error) {
      lastError = error;
      if (isAbortError(error) || attempt + 1 >= options.attempts || !isTransientError(error)) {
        throw error;
      }
      await waitForRetry(options.delay, options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function settledValue<T>(
  result: PromiseSettledResult<T>,
  resource: HomeResource,
  failures: HomeResourceFailure[],
): T | null {
  if (result.status === "fulfilled") return result.value;
  failures.push({ resource, error: result.reason });
  return null;
}

function isTransientError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  const status = typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status?: unknown }).status)
    : NaN;
  if (Number.isFinite(status)) return status >= 500 || status === 0;
  const message = error instanceof Error ? error.message : String(error);
  // `api()` currently exposes HTTP failures as text. Avoid retrying a stable
  // client error while still recovering from 5xx/proxy and transport errors.
  if (/\b4\d{2}\b/.test(message)) return false;
  return true;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
    || typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "AbortError";
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason) throw signal.reason;
  throw new DOMException("The operation was aborted", "AbortError");
}

function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  if (delay === 0) {
    throwIfAborted(signal);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason || new DOMException("The operation was aborted", "AbortError"));
    };
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
