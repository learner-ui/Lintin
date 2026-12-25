import type { ClipDetailData } from '../../../../web/app/dashboard/clips/[id]/clip-detail-types';
import { validateClipSummaryState, type ClipSummaryState } from '../../../../web/app/dashboard/clips/[id]/clip-summary-contract.ts';
import type { LibraryClip } from '../../../../web/app/dashboard/clips/library-clip-types';

type Reply = { valueJSON?: string; value?: unknown };
export type ClipBridge = {
  list(input: { limit: number; beforeID?: string; listID?: number }): Promise<Reply>;
  byIDs(input: { ids: string[] }): Promise<Reply>;
  episodeClips(input: { episodeID: number }): Promise<Reply>;
  detail(input: { id: string }): Promise<Reply>;
  create(input: { episodeID: number; startSeconds: number; endSeconds: number; title: string; requestID: string; capabilityID: string; confirmed: true }): Promise<Reply>;
  delete(input: { id: string; confirmed: true }): Promise<Reply>;
  move(input: { id: string; listID: number; confirmed: true }): Promise<Reply>;
  removeFromList(input: { id: string; confirmed: true }): Promise<Reply>;
  summaryState(input: { id: string }): Promise<Reply>;
  generateSummary(input: { id: string; requestID: string; capabilityID: string; confirmed: true }): Promise<Reply>;
  planRange(input: { episodeID: number; anchorID: number; capabilityID: string; confirmed: true; projectionID?: string }): Promise<Reply>;
};
export type DeviceClip = LibraryClip & { podcast_id: number; duration_seconds: number };
export type ClipCreation = { clip: DeviceClip; summary_status: ClipSummaryState['status']; summary_error: string | null };
export type ClipRange = { start_seconds: number; end_seconds: number; run_id: string };

const clipID = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const positiveInteger = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const optionalText = (value: unknown) => value == null || typeof value === 'string';
const validRange = (start: unknown, end: unknown) => typeof start === 'number' && typeof end === 'number'
  && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end - start <= 600;

/** Desktop Clip card fields; identities and ranges are validated before any UI sees them. */
export function readClip(value: unknown): DeviceClip {
  const clip = value as DeviceClip | null;
  if (!clip || !clipID(clip.id) || !positiveInteger(clip.episode_id) || !positiveInteger(clip.podcast_id)
    || !validRange(clip.start_seconds, clip.end_seconds) || typeof clip.title !== 'string' || clip.status !== 'SUCCEEDED'
    || typeof clip.created_at !== 'string' || typeof clip.episode_title !== 'string' || typeof clip.podcast_title !== 'string'
    || !optionalText(clip.episode_image_url) || !optionalText(clip.podcast_image_url) || !optionalText(clip.list_name)
    || !optionalText(clip.added_at) || typeof clip.excerpt !== 'string'
    || (clip.list_id != null && !positiveInteger(clip.list_id))
    || typeof clip.duration_seconds !== 'number' || !Number.isFinite(clip.duration_seconds) || clip.duration_seconds <= 0) {
    throw new Error('本机片段数据格式无效。');
  }
  return clip;
}

export function readClips(value: unknown): DeviceClip[] {
  if (!Array.isArray(value)) throw new Error('本机片段列表格式无效。');
  const clips = value.map(readClip);
  if (new Set(clips.map(clip => clip.id)).size !== clips.length) throw new Error('本机片段身份重复。');
  return clips;
}

/** Detail = card + this range's source units + its own summary state (reads never generate). */
export function clipDetailData(value: unknown, id: string, summary: ClipSummaryState): ClipDetailData {
  const detail = value as { clip?: unknown; sentences?: unknown; source_layer?: unknown } | null;
  const clip = readClip(detail?.clip);
  if (clip.id !== id || typeof detail?.source_layer !== 'string' || !Array.isArray(detail.sentences)) throw new Error('本机片段详情格式无效。');
  const sentences = detail.sentences.map(item => {
    const sentence = item as { id?: unknown; start_seconds?: unknown; end_seconds?: unknown; speaker?: unknown; text?: unknown } | null;
    if (!sentence || !Number.isSafeInteger(sentence.id) || Number(sentence.id) < 0 || typeof sentence.text !== 'string'
      || typeof sentence.start_seconds !== 'number' || typeof sentence.end_seconds !== 'number'
      || !Number.isFinite(sentence.start_seconds) || !Number.isFinite(sentence.end_seconds) || !optionalText(sentence.speaker)) {
      throw new Error('本机片段原文格式无效。');
    }
    return { id: Number(sentence.id), start_seconds: sentence.start_seconds, end_seconds: sentence.end_seconds,
      speaker: (sentence.speaker as string | null) ?? null, text: sentence.text };
  });
  return { ...clip, source_layer: detail.source_layer, sentences, summary: summary.summary, summary_status: summary.status };
}

/** Aborting a view suppresses late native replies; a committed native mutation is not undone. */
export function createClipClient(bridge: ClipBridge, requireDevice: () => void) {
  async function request<T>(signal: AbortSignal | undefined, run: () => Promise<Reply>, parse: (value: unknown) => T): Promise<T> {
    requireDevice(); signal?.throwIfAborted();
    const reply = await run(); signal?.throwIfAborted();
    return parse('value' in reply && reply.value !== undefined ? reply.value : JSON.parse(reply.valueJSON ?? 'null'));
  }
  const identity = (id: string) => { if (!clipID(id)) throw new Error('片段身份无效。'); };
  const summaryState = (id: string, signal?: AbortSignal) => { identity(id); return request(signal, () => bridge.summaryState({ id }), validateClipSummaryState); };
  async function list(signal?: AbortSignal, listID?: number) {
    const result: DeviceClip[] = [], seen = new Set<string>();
    let beforeID: string | undefined;
    for (;;) {
      const page = await request(signal, () => bridge.list({ limit: 200, ...(beforeID ? { beforeID } : {}), ...(listID ? { listID } : {}) }), readClips);
      for (const clip of page) {
        if (seen.has(clip.id)) throw new Error('片段分页身份重复，请刷新。');
        if (listID && clip.list_id !== listID) throw new Error('片段不属于当前列表。');
        seen.add(clip.id); result.push(clip);
      }
      if (page.length < 200) return result;
      beforeID = page.at(-1)!.id;
    }
  }
  return {
    list: (signal?: AbortSignal) => list(signal),
    listForList: (listID: number, signal?: AbortSignal) => {
      if (!positiveInteger(listID)) throw new Error('列表身份无效。');
      return list(signal, listID);
    },
    byIDs: async (ids: string[], signal?: AbortSignal) => {
      ids.forEach(identity);
      if (new Set(ids).size !== ids.length) throw new Error('片段身份重复。');
      const result: DeviceClip[] = [];
      for (let index = 0; index < ids.length; index += 200) {
        const batch = ids.slice(index, index + 200);
        const clips = await request(signal, () => bridge.byIDs({ ids: batch }), readClips);
        const found = new Map(clips.map(clip => [clip.id, clip]));
        if (clips.length !== batch.length || batch.some(id => !found.has(id))) throw new Error('片段已变更，请刷新。');
        result.push(...batch.map(id => found.get(id)!));
      }
      signal?.throwIfAborted();
      return result;
    },
    episodeClips: (episodeID: number, signal?: AbortSignal) => {
      if (!positiveInteger(episodeID)) throw new Error('单集身份无效。');
      return request(signal, () => bridge.episodeClips({ episodeID }), value => {
        const clips = readClips(value);
        if (clips.some(clip => clip.episode_id !== episodeID)) throw new Error('片段不属于当前单集。');
        return clips;
      });
    },
    detail: async (id: string, signal?: AbortSignal) => {
      identity(id);
      const [detail, summary] = await Promise.all([request(signal, () => bridge.detail({ id }), value => value), summaryState(id, signal)]);
      return clipDetailData(detail, id, summary);
    },
    summaryState,
    generateSummary: (id: string, capabilityID: string, signal?: AbortSignal) => { identity(id); return request(signal,
      () => bridge.generateSummary({ id, requestID: crypto.randomUUID(), capabilityID, confirmed: true }), validateClipSummaryState); },
    /** One confirmed cut with its automatic summary; the request ID makes a replay return the same Clip. */
    create: (input: { episodeID: number; startSeconds: number; endSeconds: number; title: string; requestID: string; capabilityID: string }, signal?: AbortSignal) => {
      if (!positiveInteger(input.episodeID) || !validRange(input.startSeconds, input.endSeconds)) throw new Error('片段范围无效，请重试。');
      return request(signal, () => bridge.create({ ...input, confirmed: true }), value => {
        const result = value as ClipCreation | null;
        const clip = readClip(result?.clip);
        if (!['NOT_STARTED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STALE'].includes(String(result?.summary_status)) || !optionalText(result?.summary_error)) {
          throw new Error('本机片段创建结果格式无效。');
        }
        return { clip, summary_status: result!.summary_status, summary_error: result!.summary_error ?? null };
      });
    },
    planRange: (episodeID: number, anchorID: number, capabilityID: string, signal?: AbortSignal, projectionID?: string) => {
      if (!positiveInteger(episodeID) || !Number.isSafeInteger(anchorID) || anchorID < 0) throw new Error('选段参数无效。');
      return request(signal, () => bridge.planRange({ episodeID, anchorID, capabilityID, confirmed: true, ...(projectionID ? { projectionID } : {}) }), value => {
        const range = value as ClipRange | null;
        if (!range || !validRange(range.start_seconds, range.end_seconds) || typeof range.run_id !== 'string') throw new Error('模型没有返回有效的原文范围，请重试或手动选择；尚未创建片段。');
        return range;
      });
    },
    delete: (id: string, signal?: AbortSignal) => { identity(id); return request(signal, () => bridge.delete({ id, confirmed: true }), value => {
      if (value !== id) throw new Error('删除的片段身份不一致。');
    }); },
    move: (id: string, listID: number, signal?: AbortSignal) => { identity(id); return request(signal, () => bridge.move({ id, listID, confirmed: true }), value => {
      if ((value as { id?: unknown } | null)?.id !== listID) throw new Error('列表身份不一致。');
    }); },
    removeFromList: (id: string, signal?: AbortSignal) => { identity(id); return request(signal, () => bridge.removeFromList({ id, confirmed: true }), value => {
      if (value !== id) throw new Error('片段身份不一致。');
    }); },
  };
}
