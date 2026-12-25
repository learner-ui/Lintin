import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types.ts';
import { requireCloudDevice } from '../cloud/cloud-client.ts';
import {
  fetchCloudEpisodeDetail,
  getOrComputeEpisodeDerived,
  peekCloudEpisodeDetail,
  readCloudEpisodeAccess,
  type CloudEpisodeDetail,
} from '../cloud/cloud-episode-detail.ts';
import { createASRClient, type ASRBridge } from './asr-client.ts';
import type { ASREpisodeState, TranscriptSegment, TranscriptSummary } from './asr-contract.ts';

const MAX_SEGMENT_SECONDS = 604800;

function episodeHexSuffix(episodeID: number): string {
  return Math.max(1, episodeID).toString(16).padStart(12, '0').slice(-12).toUpperCase();
}

function cloudTaskID(episodeID: number): string {
  return `00000000-0000-4000-8000-${episodeHexSuffix(episodeID)}`;
}

function cloudProjectionID(episodeID: number, hasCorrected: boolean): string {
  return `${hasCorrected ? '11111111-1111-4111-8111' : '00000000-0000-4000-8000'}-${episodeHexSuffix(episodeID)}`;
}

function finiteNonNeg(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function sanitizeSegmentText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\0/g, '').trim() : '';
}

function fallbackTranscriptRows(detail: CloudEpisodeDetail): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  if (Array.isArray(detail.sections) && detail.sections.length > 0) {
    for (const section of detail.sections) {
      if (!section || typeof section !== 'object') continue;
      const speaker = typeof section.speaker === 'string' && section.speaker.trim() ? section.speaker.trim() : null;
      const startSeconds = finiteNonNeg(section.start_seconds ?? section.start);
      const endSeconds = finiteNonNeg(section.end_seconds ?? section.end);
      const paragraphs = Array.isArray(section.paragraphs)
        ? section.paragraphs
        : typeof section.text === 'string'
          ? [section.text]
          : typeof section.content === 'string'
            ? [section.content]
            : [];
      for (const paragraph of paragraphs) {
        const clean = sanitizeSegmentText(paragraph);
        if (!clean) continue;
        rows.push({
          text: clean,
          speaker,
          ...(startSeconds != null ? { start_seconds: startSeconds } : {}),
          ...(endSeconds != null ? { end_seconds: endSeconds } : {}),
        });
      }
    }
    if (rows.length > 0) return rows;
  }
  if (typeof detail.transcript_markdown === 'string' && detail.transcript_markdown.trim()) {
    for (const rawLine of detail.transcript_markdown.split(/\r?\n+/)) {
      const clean = sanitizeSegmentText(rawLine.replace(/^#+\s*/, ''));
      if (!clean) continue;
      rows.push({ text: clean });
    }
  }
  return rows;
}

function normalizedTranscriptSegments(detail: CloudEpisodeDetail): {
  segments: TranscriptSegment[];
  hasCorrected: boolean;
} {
  const access = readCloudEpisodeAccess(detail);
  if (access.locked) {
    return { segments: [], hasCorrected: false };
  }
  const hasCorrected = Boolean(detail.quality?.has_corrected);
  const rawRows = Array.isArray(detail.sentences) && detail.sentences.length > 0
    ? detail.sentences
    : Array.isArray(detail.segments) && detail.segments.length > 0
      ? detail.segments
      : fallbackTranscriptRows(detail);

  const normalized: TranscriptSegment[] = [];
  let prevStart = 0;
  for (const row of rawRows) {
    if (!row || typeof row !== 'object') continue;
    const text = sanitizeSegmentText(row.text);
    if (!text) continue;
    const rawStart = finiteNonNeg(row.start_seconds ?? row.start) ?? prevStart;
    const start = Math.min(MAX_SEGMENT_SECONDS, Math.max(prevStart, rawStart));
    const rawEnd = finiteNonNeg(row.end_seconds ?? row.end) ?? start;
    const end = Math.min(MAX_SEGMENT_SECONDS, Math.max(start, rawEnd));
    const speaker = typeof row.speaker === 'string' && sanitizeSegmentText(row.speaker)
      ? sanitizeSegmentText(row.speaker)
      : null;
    prevStart = start;
    normalized.push({
      index: normalized.length,
      start,
      end,
      text,
      speaker,
    });
  }
  return { segments: normalized, hasCorrected };
}

function normalizedSHA256(detail: CloudEpisodeDetail): string {
  const raw = detail.quality?.corrected_sha256;
  return typeof raw === 'string' && /^[0-9a-f]{64}$/i.test(raw) ? raw.toLowerCase() : '0'.repeat(64);
}

type CachedTranscriptSnapshot = {
  segments: TranscriptSegment[];
  hasCorrected: boolean;
  contentBytes: number;
  rawSHA256: string;
  language: string | null;
};

export function readCachedTranscriptSnapshot(detail: CloudEpisodeDetail, episodeID: number): CachedTranscriptSnapshot {
  return getOrComputeEpisodeDerived(detail, `asr:${episodeID}`, () => {
    const { segments, hasCorrected } = normalizedTranscriptSegments(detail);
    const contentBytes = segments.length
      ? Math.max(1, new TextEncoder().encode(segments.map(item => item.text).join('\n')).length)
      : 0;
    const language = typeof detail.episode?.language === 'string' && detail.episode.language.trim()
      ? detail.episode.language.trim()
      : null;
    return {
      segments,
      hasCorrected,
      contentBytes,
      rawSHA256: normalizedSHA256(detail),
      language,
    };
  });
}

export function deriveASREpisodeStateFromDetail(detail: CloudEpisodeDetail, episodeID: number): ASREpisodeState {
  const snapshot = readCachedTranscriptSnapshot(detail, episodeID);
  if (!snapshot.segments.length) {
    return {
      episodeID,
      transcriptRevision: 0,
      task: null,
      transcript: null,
    };
  }
  const sourceKind = snapshot.hasCorrected ? 'transcript_corrected' : 'transcript_raw';
  const revision = snapshot.hasCorrected ? 2 : 1;
  const taskID = cloudTaskID(episodeID);
  const projectionID = cloudProjectionID(episodeID, snapshot.hasCorrected);
  return {
    episodeID,
    transcriptRevision: revision,
    task: null,
    transcript: {
      episodeID,
      taskID,
      projectionID,
      revision,
      rawSHA256: snapshot.rawSHA256,
      language: snapshot.language,
      segmentCount: snapshot.segments.length,
      contentBytes: snapshot.contentBytes,
      sourceKind,
      timingStatus: 'word_timestamps',
    },
  };
}

function mapSnapshotToTranscriptSentences(
  snapshot: CachedTranscriptSnapshot,
  summary: TranscriptSummary,
): TranscriptSentence[] {
  const source = summary.sourceKind ?? (summary.projectionID ? 'transcript_corrected' : 'transcript_raw');
  return snapshot.segments.map(segment => ({
    id: segment.index,
    start_seconds: segment.start,
    end_seconds: segment.end,
    text: segment.text,
    speaker: segment.speaker,
    kind: 'sentence',
    source,
  }));
}

export function peekCloudTranscriptSentences(summary: TranscriptSummary): TranscriptSentence[] | null {
  const detail = peekCloudEpisodeDetail(summary.episodeID);
  if (!detail) return null;
  const snapshot = readCachedTranscriptSnapshot(detail, summary.episodeID);
  if (snapshot.segments.length !== summary.segmentCount) return null;
  return mapSnapshotToTranscriptSentences(snapshot, summary);
}

export async function readCloudTranscriptSentencesDirect(
  summary: TranscriptSummary,
  signal: AbortSignal,
): Promise<TranscriptSentence[]> {
  requireCloudDevice();
  signal.throwIfAborted();
  const detail = await fetchCloudEpisodeDetail(summary.episodeID, { signal });
  signal.throwIfAborted();
  const snapshot = readCachedTranscriptSnapshot(detail, summary.episodeID);
  return mapSnapshotToTranscriptSentences(snapshot, summary);
}

const bridge: ASRBridge = {
  async episodeState({ episodeID }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    return { state: deriveASREpisodeStateFromDetail(detail, episodeID) };
  },

  async segments({ episodeID, offset, limit }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    const snapshot = readCachedTranscriptSnapshot(detail, episodeID);
    const taskID = cloudTaskID(episodeID);
    const projectionID = cloudProjectionID(episodeID, snapshot.hasCorrected);
    const slice = snapshot.segments.slice(offset, offset + limit);
    return {
      episodeID,
      taskID,
      projectionID,
      offset,
      segments: slice,
    };
  },

  async start() {
    throw new Error('云端转录请通过单集处理队列发起。');
  },

  async cancel() {
    throw new Error('云端转录任务请在队列页管理。');
  },

  async resumeRemote() {
    throw new Error('云端转录由服务器后台自动跟踪。');
  },

  async deleteTranscript() {
    throw new Error('云端公开/已处理逐字稿不支持在手机端删除。');
  },
};

export const nativeASR = createASRClient(bridge, requireCloudDevice);
