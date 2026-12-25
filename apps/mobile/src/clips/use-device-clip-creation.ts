import { useCallback, useEffect, useRef } from 'react';
import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types';
import { transcriptClipRange } from '../../../../web/lib/transcript-clip-range';
import type { KnowledgeModel } from '../knowledge/knowledge-client';
import { currentModel, nativeKnowledge } from '../knowledge/native-knowledge';
import type { DeviceClip } from './clip-client';
import { nativeClips } from './native-clips';

type Notify = (message: string, details?: { description?: string; clipId?: string }) => void;

/** Web `createSentenceClip` on the native repository: the current model service, one cut + summary (as on Web). */
export function useDeviceClipCreation(episodeID: number, notify: Notify, notifyError: (message: string) => void,
                                      onCreated: (clip: DeviceClip) => void,
                                      models: (signal: AbortSignal) => Promise<KnowledgeModel[]> = nativeKnowledge.models, client = nativeClips,
                                      projectionID?: string) {
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [episodeID, projectionID]);
  const createClip = useCallback(async (sentence: TranscriptSentence, contextual = false) => {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    try {
      const { capabilityID } = await currentModel(controller.signal, models);
      const anchor = Number(sentence.id);
      const range = contextual ? await client.planRange(episodeID, anchor, capabilityID, controller.signal, projectionID) : transcriptClipRange(sentence);
      if (!Number.isFinite(range.start_seconds) || !Number.isFinite(range.end_seconds) || range.start_seconds < 0 || range.end_seconds <= range.start_seconds) {
        throw new Error('选段范围无效，请重试。');
      }
      notify('正在创建片段…');
      const created = await client.create({ episodeID, startSeconds: range.start_seconds, endSeconds: range.end_seconds,
        title: sentence.text.replace(/\s+/g, ' ').slice(0, 36), requestID: crypto.randomUUID(), capabilityID }, controller.signal);
      notify('片段已创建', { description: created.summary_status === 'RUNNING' ? '片段正在处理，摘要将自动生成。' : created.summary_error || '片段已就绪。', clipId: created.clip.id });
      onCreated(created.clip);
    } catch (error) {
      if (!controller.signal.aborted) notifyError(error instanceof Error ? error.message : '片段生成失败');
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [client, episodeID, models, notify, notifyError, onCreated, projectionID]);
  return { createClip };
}
