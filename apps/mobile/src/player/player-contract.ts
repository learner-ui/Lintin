export type NativePlayerState = {
  schemaVersion: 1; sessionId: string | null; sequence: number; episodeID: number | null; title: string | null;
  status: 'idle' | 'loading' | 'buffering' | 'playing' | 'paused' | 'failed';
  position: number; duration: number | null; rate: number; volume: number; error: string | null;
  hasPrevious: boolean; hasNext: boolean;
  /** Native Clip review on the same engine; top-level fields then describe the paused episode. */
  clipReview: NativeClipReview | null;
  /** Canonical YouTube identity; the device AVPlayer owns media and the clock. */
  youtubeVideoID: string | null;
};
export type NativeClipReview = {
  clipIDs: string[]; index: number; autoplayNext: boolean; clipID: string;
  status: NativePlayerState['status']; position: number; duration: number | null; error: string | null;
};
export const idlePlayer: NativePlayerState = { schemaVersion: 1, sessionId: null, sequence: 0, episodeID: null, title: null, status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: false, clipReview: null, youtubeVideoID: null };
const statuses = ['idle', 'loading', 'buffering', 'playing', 'paused', 'failed'];

function readClipReview(value: unknown): NativeClipReview | null {
  if (value == null) return null;
  const review = value as Partial<NativeClipReview>;
  const ids = review.clipIDs;
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) || new Set(ids).size !== ids.length
    || !Number.isSafeInteger(review.index) || Number(review.index) < 0 || Number(review.index) >= ids.length
    || review.clipID !== ids[Number(review.index)] || typeof review.autoplayNext !== 'boolean'
    || !statuses.includes(String(review.status)) || !Number.isFinite(review.position) || Number(review.position) < 0
    || (review.duration != null && (!Number.isFinite(review.duration) || review.duration <= 0))
    || (review.error != null && typeof review.error !== 'string')) throw new Error('无效的片段回顾状态。');
  return { clipIDs: [...ids], index: Number(review.index), autoplayNext: review.autoplayNext, clipID: review.clipID,
    status: review.status as NativePlayerState['status'], position: Number(review.position), duration: review.duration ?? null, error: review.error ?? null };
}

export function requirePlayerCapability(value: unknown): void {
  const descriptor = value as { schemaVersion?: unknown; capabilities?: unknown } | null;
  if (!descriptor || descriptor.schemaVersion !== 1 || !Array.isArray(descriptor.capabilities)
    || !descriptor.capabilities.includes('player.snapshot.session-sequence.v1')
    || !descriptor.capabilities.includes('player.settings.v1')) {
    throw new Error('原生播放器协议不兼容，请更新 App。');
  }
}

export function readPlayerState(value: unknown): NativePlayerState {
  const row = value as Partial<NativePlayerState> | null;
  if (!row || row.schemaVersion !== 1 || typeof row.sessionId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.sessionId)
    || !Number.isSafeInteger(row.sequence) || Number(row.sequence) < 1
    || !statuses.includes(String(row.status))
    || !Number.isFinite(row.position) || Number(row.position) < 0
    || !Number.isFinite(row.rate) || Number(row.rate) < 0.5 || Number(row.rate) > 3.5
    || !Number.isFinite(row.volume) || Number(row.volume) < 0 || Number(row.volume) > 1
    || (row.duration != null && (!Number.isFinite(row.duration) || row.duration <= 0))
    || (row.episodeID != null && (!Number.isSafeInteger(row.episodeID) || row.episodeID <= 0))
    || (row.title != null && typeof row.title !== 'string') || (row.error != null && typeof row.error !== 'string')
    || (row.hasPrevious != null && typeof row.hasPrevious !== 'boolean') || (row.hasNext != null && typeof row.hasNext !== 'boolean')
    || (row.status !== 'idle' && row.episodeID == null)
    || (row.youtubeVideoID != null && (typeof row.youtubeVideoID !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(row.youtubeVideoID) || row.episodeID == null))) throw new Error('无效的原生播放状态。');
  return { schemaVersion: 1, sessionId: row.sessionId, sequence: Number(row.sequence), episodeID: row.episodeID ?? null, title: row.title ?? null,
    status: row.status as NativePlayerState['status'], position: Number(row.position), duration: row.duration ?? null, rate: Number(row.rate), volume: Number(row.volume), error: row.error ?? null,
    hasPrevious: row.hasPrevious ?? false, hasNext: row.hasNext ?? false, clipReview: readClipReview(row.clipReview),
    youtubeVideoID: row.youtubeVideoID ?? null };
}

export function latestPlayerState(current: NativePlayerState, incoming: NativePlayerState) {
  return current.sessionId !== incoming.sessionId || incoming.sequence <= current.sequence ? current : incoming;
}
