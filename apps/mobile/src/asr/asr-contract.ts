export type ASRStatus = 'PENDING' | 'SUBMITTING' | 'WAITING_REMOTE' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type ASRFailure = 'SUBMISSION_OUTCOME_UNKNOWN' | 'REMOTE_FAILED' | 'INVALID_RESULT'
  | 'PROVIDER_UNAVAILABLE' | 'REQUEST_REJECTED' | 'STORAGE_FAILED'
  | 'AUTHENTICATION_FAILED' | 'QUOTA_EXCEEDED' | 'RATE_LIMITED' | 'MEDIA_PREPARATION_FAILED';
export type ASRTask = {
  id: string; episodeID: number; status: ASRStatus; providerName: string; model: string;
  hasRemoteTask: boolean; errorCode: ASRFailure | null;
  processing?: { activity: string; progress: number; estimatedDurationSeconds: number; elapsedSeconds: number; startedAt: number };
};
export type TranscriptSummary = {
  episodeID: number; taskID: string; revision: number; rawSHA256: string;
  language: string | null; segmentCount: number; contentBytes: number; projectionID?: string;
  sourceKind?: 'transcript_raw' | 'transcript_corrected'; timingStatus?: 'word_timestamps' | 'unavailable';
};
export type ASREpisodeState = {
  episodeID: number; transcriptRevision: number; task: ASRTask | null; transcript: TranscriptSummary | null;
};
export type TranscriptSegment = { index: number; start: number; end: number; text: string; speaker: string | null };

const statuses: readonly string[] = ['PENDING', 'SUBMITTING', 'WAITING_REMOTE', 'COMPLETED', 'FAILED', 'CANCELLED'];
const failures: readonly string[] = ['SUBMISSION_OUTCOME_UNKNOWN', 'REMOTE_FAILED', 'INVALID_RESULT',
  'PROVIDER_UNAVAILABLE', 'REQUEST_REJECTED', 'STORAGE_FAILED',
  'AUTHENTICATION_FAILED', 'QUOTA_EXCEEDED', 'RATE_LIMITED', 'MEDIA_PREPARATION_FAILED'];
const invalid = () => new Error('设备返回的转录数据无效，请重新读取。');
const integer = (n: unknown, min = 0): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= min;
const uuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}$/.test(s);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
const optionalText = (s: unknown): s is string | null | undefined => s == null || typeof s === 'string';

export function isASRActive(task: ASRTask | null) {
  return task != null && ['PENDING', 'SUBMITTING', 'WAITING_REMOTE'].includes(task.status);
}

// Project the native schema explicitly: never retain raw provider data, URLs or credentials.
export function readASRState(value: unknown, episodeID: number): ASREpisodeState {
  const row = object(object(value).state);
  if (!integer(episodeID, 1) || row.episodeID !== episodeID || !integer(row.transcriptRevision)) throw invalid();
  let task: ASRTask | null = null;
  if (row.task != null) {
    const t = object(row.task);
    if (!uuid(t.id) || t.episodeID !== episodeID || typeof t.status !== 'string' || !statuses.includes(t.status)
      || typeof t.providerName !== 'string' || typeof t.model !== 'string' || typeof t.hasRemoteTask !== 'boolean'
      || (t.errorCode != null && (typeof t.errorCode !== 'string' || !failures.includes(t.errorCode)))
      || (t.status === 'WAITING_REMOTE' && !t.hasRemoteTask)) throw invalid();
    task = { id: t.id, episodeID, status: t.status as ASRStatus, providerName: t.providerName, model: t.model,
      hasRemoteTask: t.hasRemoteTask, errorCode: t.errorCode as ASRFailure | null ?? null };
    if (t.processing != null) {
      const p = object(t.processing);
      if (!['queued', 'preparing_audio', 'transcribing'].includes(String(p.activity)) || !integer(p.progress) || Number(p.progress) > 100
        || !integer(p.estimatedDurationSeconds, 1) || typeof p.elapsedSeconds !== 'number' || !Number.isFinite(p.elapsedSeconds) || p.elapsedSeconds < 0
        || typeof p.startedAt !== 'number' || !Number.isFinite(p.startedAt) || p.startedAt < 0) throw invalid();
      task.processing = { activity: String(p.activity), progress: Number(p.progress),
        estimatedDurationSeconds: Number(p.estimatedDurationSeconds), elapsedSeconds: p.elapsedSeconds, startedAt: p.startedAt };
    }
  }
  let transcript: TranscriptSummary | null = null;
  if (row.transcript != null) {
    const t = object(row.transcript);
    if (t.episodeID !== episodeID || !uuid(t.taskID) || !integer(t.revision, 1) || t.revision !== row.transcriptRevision
      || typeof t.rawSHA256 !== 'string' || !/^[a-f0-9]{64}$/.test(t.rawSHA256) || !optionalText(t.language)
      || (t.projectionID != null && !uuid(t.projectionID))
      || (t.sourceKind != null && !['transcript_raw', 'transcript_corrected'].includes(String(t.sourceKind)))
      || (t.timingStatus != null && !['word_timestamps', 'unavailable'].includes(String(t.timingStatus)))
      || (t.timingStatus === 'word_timestamps' && (!uuid(t.projectionID) || t.sourceKind == null))
      || !integer(t.segmentCount) || t.segmentCount > 200_000 || !integer(t.contentBytes, 1)) throw invalid();
    transcript = { episodeID, taskID: t.taskID, revision: t.revision, rawSHA256: t.rawSHA256,
      language: t.language ?? null, segmentCount: t.segmentCount, contentBytes: t.contentBytes,
      ...(t.projectionID ? { projectionID: t.projectionID as string } : {}),
      ...(t.sourceKind ? { sourceKind: t.sourceKind as TranscriptSummary['sourceKind'] } : {}),
      ...(t.timingStatus ? { timingStatus: t.timingStatus as TranscriptSummary['timingStatus'] } : {}) };
  }
  // The current task can differ from the retained transcript during a replacement or after a failure.
  return { episodeID, transcriptRevision: row.transcriptRevision, task, transcript };
}

export function readTranscriptPage(value: unknown, transcript: TranscriptSummary, offset: number, limit: number): TranscriptSegment[] {
  const row = object(value);
  if (!integer(offset) || offset > transcript.segmentCount || !integer(limit, 1) || limit > 500
    || (row.projectionID ?? null) !== (transcript.projectionID ?? null)
    || row.episodeID !== transcript.episodeID || row.taskID !== transcript.taskID || row.offset !== offset
    || !Array.isArray(row.segments) || row.segments.length !== Math.min(limit, transcript.segmentCount - offset)) throw invalid();
  let previousStart = 0;
  return row.segments.map((value: unknown, i: number) => {
    const s = object(value);
    if (s.index !== offset + i || typeof s.start !== 'number' || !Number.isFinite(s.start) || s.start < previousStart
      || typeof s.end !== 'number' || !Number.isFinite(s.end) || s.end < s.start || s.end > 604800
      || typeof s.text !== 'string' || !s.text.trim() || s.text.includes('\0') || !optionalText(s.speaker)) throw invalid();
    previousStart = s.start;
    return { index: offset + i, start: s.start, end: s.end, text: s.text, speaker: s.speaker ?? null };
  });
}
