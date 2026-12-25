import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { syncCloudPersistentScope } from './cloud-persistent-cache.ts';
import {
  resolveUploadedEpisodeID,
  type CloudUploadedEpisodeRow,
  type CloudUploadJobSnapshot,
  type CloudUploadReply,
} from './cloud-session-restore.ts';

export type CloudUser = {
  id: number;
  email: string;
  role: 'admin' | 'member';
  status: string;
  display_name?: string | null;
};

export type CloudAuthState =
  | { mode: 'unauthenticated'; authenticated: false; scope: 'unauthenticated'; origin?: string; user?: undefined }
  | { mode: 'cloud'; authenticated: true; scope: string; origin?: string; user: CloudUser };

export type CloudMode = CloudAuthState;

export const signedOutMode: CloudAuthState = {
  mode: 'unauthenticated',
  authenticated: false,
  scope: 'unauthenticated',
};

export type CloudUploadPickResult = {
  cancelled: boolean;
  token?: string;
  name?: string;
  bytes?: number;
};

export const cloudPlugin = registerPlugin<{
  restore(): Promise<CloudAuthState>;
  requestCode(options: { email: string }): Promise<{ sent: boolean }>;
  verify(options: { email: string; code: string }): Promise<CloudAuthState>;
  passwordLogin(options: { email: string; password: string }): Promise<CloudAuthState>;
  passwordSignup(options: { email: string; password: string }): Promise<{ sent: boolean }>;
  requestPasswordReset(options: { email: string }): Promise<{ sent: boolean }>;
  resetPassword(options: { email: string; code: string; password: string }): Promise<{ reset: boolean }>;
  requestDeleteCode(options: { scope: string }): Promise<{ sent: boolean }>;
  deleteAccount(options: { scope: string; code: string }): Promise<{ json: string }>;
  logout(): Promise<CloudAuthState>;
  request(options: { path: string; method: string; body?: string; scope: string; requestID: string }): Promise<{ json: string }>;
  cancel(options: { requestID: string }): Promise<void>;
  pickUploadAudio(options: { confirmed: true }): Promise<CloudUploadPickResult>;
  uploadAudio(options: {
    scope: string;
    token: string;
    title: string;
    description: string;
    keywords: string;
    speakers: string;
    requestID: string;
  }): Promise<{ json: string }>;
  discardUploadAudio(options: { token: string; requestID?: string }): Promise<void>;
  exportEpisode(options: { scope: string; episodeID: number; kind: 'markdown' | 'srt' }): Promise<{ completed?: boolean }>;
  shareItem(options: { text: string; url?: string }): Promise<{ completed?: boolean }>;
  addListener(event: 'sessionExpired', callback: () => void): Promise<PluginListenerHandle>;
}>('LintinCloud');

// Only the native session chooses an origin. Never fall back to a live service.
const DEFAULT_CLOUD_ORIGIN = 'https://unconfigured.invalid';

let activeScope: string | null = null;
let activeCacheScope: string | null = null;
let activeUser: CloudUser | null = null;
let activeOrigin: string = DEFAULT_CLOUD_ORIGIN;

export function normalizeCloudOrigin(origin?: string | null): string {
  const cleaned = (origin || DEFAULT_CLOUD_ORIGIN).trim().replace(/\/+$/, '');
  return cleaned.startsWith('https://') ? cleaned : DEFAULT_CLOUD_ORIGIN;
}

export function formatCloudCacheScope(
  scope: string | null | undefined,
  user?: CloudUser | null,
  origin?: string | null,
): string | null {
  if (!scope || scope === 'unauthenticated' || scope === 'none' || scope === 'local') {
    return null;
  }
  if (user && Number.isSafeInteger(user.id) && user.id > 0) {
    const cleanOrigin = normalizeCloudOrigin(origin);
    return `cloud:${cleanOrigin}:user-${user.id}`;
  }
  return scope;
}

export function setActiveCloudScope(
  scope: string | null,
  user: CloudUser | null = null,
  origin?: string | null,
) {
  const normalized = scope && scope !== 'unauthenticated' ? scope : null;
  const nextCacheScope = formatCloudCacheScope(normalized, user, origin);
  syncCloudPersistentScope(nextCacheScope);
  activeScope = normalized;
  activeCacheScope = nextCacheScope;
  activeUser = normalized ? user : null;
  activeOrigin = normalized ? normalizeCloudOrigin(origin) : DEFAULT_CLOUD_ORIGIN;
}

export function activeCloudOrigin(): string {
  return activeOrigin;
}

export function activeCloudScope(): string | null {
  return activeScope;
}

export function activeCloudCacheScope(): string | null {
  return activeCacheScope ?? activeScope;
}

export const activeCloudStorageScope = activeCloudCacheScope;

export function activeCloudUser(): CloudUser | null {
  return activeUser;
}

export function requireActiveCloudScope(): string {
  if (!activeScope) throw new Error('请先登录云端账号。');
  return activeScope;
}

export function requireCloudDevice() {
  if (!Capacitor.isNativePlatform()) throw new Error('请在 iOS App 中登录云端账号。');
}

/** Explicit native transport; credentials and media cookies never cross this port. */
export async function cloudRequest<T>(
  scope: string,
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  requireCloudDevice();
  options.signal?.throwIfAborted();
  const requestID = crypto.randomUUID();
  const cancel = () => { void cloudPlugin.cancel({ requestID }).catch(() => { /* The response is also fenced below. */ }); };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const reply = await cloudPlugin.request({
      scope,
      path,
      requestID,
      method: options.method ?? 'GET',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    options.signal?.throwIfAborted();
    return JSON.parse(reply.json) as T;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
}

export async function cloudApi<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  return cloudRequest<T>(requireActiveCloudScope(), path, options);
}

export async function cloudUploadAudio(
  payload: { token: string; title: string; description: string; keywords: string; speakers: string },
  signal?: AbortSignal,
): Promise<{ episode_id: number; episode?: { id: number } }> {
  requireCloudDevice();
  const scope = requireActiveCloudScope();
  signal?.throwIfAborted();
  const requestID = crypto.randomUUID();
  const cancel = () => { void cloudPlugin.discardUploadAudio({ token: payload.token, requestID }).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let reply: CloudUploadReply;
  try {
    const raw = await cloudPlugin.uploadAudio({ scope, requestID, ...payload });
    signal?.throwIfAborted();
    reply = JSON.parse(raw.json) as CloudUploadReply;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  const episodeID = await resolveUploadedEpisodeID(
    reply,
    {
      pollJob: (jobID, pollSignal) =>
        cloudRequest<CloudUploadJobSnapshot>(scope, `/api/jobs/${encodeURIComponent(jobID)}`, { signal: pollSignal }),
      listRecentUploads: uploadSignal =>
        cloudRequest<CloudUploadedEpisodeRow[]>(scope, '/api/episodes?state=uploads&sort=newest&limit=5', { signal: uploadSignal }),
    },
    { expectedTitle: payload.title, signal },
  );
  return { episode_id: episodeID, episode: { id: episodeID } };
}

export async function cloudExportEpisode(episodeID: number, kind: 'markdown' | 'srt'): Promise<boolean> {
  requireCloudDevice();
  const scope = requireActiveCloudScope();
  const result = await cloudPlugin.exportEpisode({ scope, episodeID, kind });
  return Boolean(result.completed);
}

export async function cloudShareItem(text: string, url?: string): Promise<boolean> {
  requireCloudDevice();
  const result = await cloudPlugin.shareItem({ text, url });
  return Boolean(result.completed);
}
