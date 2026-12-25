import type { CloudAuthState } from './cloud-client.ts';

export const RESTORE_TIMEOUT_MS = 15_000;
export const DEFAULT_RESTORE_BACKOFF_MS = [1_500, 3_000] as const;

const TERMINAL_JOB_STATUSES = new Set(['FAILED', 'STALE', 'STOPPED', 'CANCELLED']);

function abortError(): DOMException {
  return new DOMException('Cancelled', 'AbortError');
}

export function isAbortError(reason: unknown): boolean {
  return (reason instanceof DOMException && reason.name === 'AbortError')
    || (reason instanceof Error && reason.name === 'AbortError');
}

export function isNonRetryableAuthError(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const record = reason as { message?: unknown; code?: unknown; status?: unknown };
  if (record.status === 401 || record.status === 403) return true;
  const code = typeof record.code === 'string' ? record.code : '';
  if (code === 'CLOUD_KEYCHAIN_UNAVAILABLE') return true;
  if (/^(401|403|UNAUTHORIZED|FORBIDDEN|SIGNED_OUT|CLOUD_SIGNED_OUT|CLOUD_LOGIN_FAILED|CLOUD_FORBIDDEN)$/i.test(code)) {
    return true;
  }
  const message = typeof record.message === 'string' ? record.message : '';
  return /\b(401|403|signedOut|unauthorized)\b|未登录|登录已过期|请重新登录|请先登录|会话已失效|账号已被禁用/i.test(message);
}

function withAttemptTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(abortError()));
    const timer = setTimeout(() => {
      finish(() => reject(new Error('连接云端服务超时，请检查网络后重试。')));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    operation().then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    );
  });
}

function waitDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function restoreCloudSessionWithRetry(
  restoreOnce: () => Promise<CloudAuthState>,
  options: {
    timeoutMs?: number;
    backoffMs?: readonly number[];
    signal?: AbortSignal;
  } = {},
): Promise<CloudAuthState> {
  const timeoutMs = options.timeoutMs ?? RESTORE_TIMEOUT_MS;
  const backoffMs = options.backoffMs ?? DEFAULT_RESTORE_BACKOFF_MS;
  const maxAttempts = backoffMs.length + 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      return await withAttemptTimeout(restoreOnce, timeoutMs, options.signal);
    } catch (reason) {
      if (isAbortError(reason) || options.signal?.aborted) {
        throw abortError();
      }
      if (isNonRetryableAuthError(reason)) {
        throw reason;
      }
      lastError = reason;
      if (attempt < backoffMs.length) {
        await waitDelay(backoffMs[attempt], options.signal);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('无法连接云端服务器，请重试。');
}

export function shouldHandleSessionExpired(input: {
  alive: boolean;
  restoring: boolean;
  authenticated: boolean;
}): boolean {
  return input.alive && !input.restoring && input.authenticated;
}

export type CloudUploadReply = {
  episode_id?: number | null;
  episode?: { id?: number | null } | null;
  job_id?: string | null;
  status?: string | null;
  error_message?: string | null;
};

export type CloudUploadJobSnapshot = {
  job_id?: string;
  status: string;
  error_message?: string | null;
  episode_id?: number | null;
  result_episode_id?: number | null;
};

export type CloudUploadedEpisodeRow = {
  id?: number | null;
  title?: string | null;
};

function positiveSafeID(value: unknown): number | null {
  const parsed = Number(value ?? 0);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function resolveUploadedEpisodeID(
  reply: CloudUploadReply,
  deps: {
    pollJob: (jobID: string, signal?: AbortSignal) => Promise<CloudUploadJobSnapshot>;
    listRecentUploads: (signal?: AbortSignal) => Promise<CloudUploadedEpisodeRow[]>;
  },
  options: {
    expectedTitle?: string;
    pollIntervalMs?: number;
    maxPolls?: number;
    signal?: AbortSignal;
  } = {},
): Promise<number> {
  const directID = positiveSafeID(reply.episode_id ?? reply.episode?.id);
  if (directID) return directID;

  const jobID = typeof reply.job_id === 'string' ? reply.job_id.trim() : '';
  if (!jobID) {
    throw new Error('云端上传未返回有效的单集标识。');
  }

  const pollIntervalMs = options.pollIntervalMs ?? 900;
  const maxPolls = options.maxPolls ?? 120;
  let jobStatus = typeof reply.status === 'string' ? reply.status : 'PENDING';
  let jobSnapshot: CloudUploadJobSnapshot | null = null;

  if (TERMINAL_JOB_STATUSES.has(jobStatus)) {
    throw new Error(reply.error_message || '云端音频登记失败，请重试。');
  }

  if (jobStatus !== 'SUCCEEDED') {
    for (let i = 0; i < maxPolls; i += 1) {
      options.signal?.throwIfAborted();
      const snapshot = await deps.pollJob(jobID, options.signal);
      jobSnapshot = snapshot;
      jobStatus = snapshot.status;
      if (jobStatus === 'SUCCEEDED') break;
      if (TERMINAL_JOB_STATUSES.has(jobStatus)) {
        throw new Error(snapshot.error_message || '云端音频登记失败，请重试。');
      }
      await waitDelay(pollIntervalMs, options.signal);
    }
    if (jobStatus !== 'SUCCEEDED') {
      throw new Error('云端音频处理超时，请稍后在资料库查看。');
    }
  }

  const fromJob = positiveSafeID(jobSnapshot?.result_episode_id ?? jobSnapshot?.episode_id);
  if (fromJob) return fromJob;

  options.signal?.throwIfAborted();
  const uploads = await deps.listRecentUploads(options.signal);
  const cleanTitle = options.expectedTitle?.trim() ?? '';
  if (cleanTitle) {
    const matched = uploads.find(row => typeof row?.title === 'string' && row.title.trim() === cleanTitle && positiveSafeID(row.id) !== null);
    const matchedID = positiveSafeID(matched?.id);
    if (matchedID) return matchedID;
  }
  for (const row of uploads) {
    const id = positiveSafeID(row?.id);
    if (id) return id;
  }

  throw new Error('云端上传未返回有效的单集标识。');
}
