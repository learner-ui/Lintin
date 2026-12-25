import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipDetailPort } from '../../../../web/app/dashboard/clips/[id]/clip-detail-surface';
import type { ClipDetailData } from '../../../../web/app/dashboard/clips/[id]/clip-detail-types';
import type { ClipSummary } from '../../../../web/app/dashboard/clips/[id]/clip-summary-contract';
import type { NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { ListDraft } from '../../../../web/app/dashboard/lists/list-editor';
import { nativeSavedLists } from '../lists/native-saved-lists';
import { createDeviceList } from './clip-lists';
import { nativeClips } from './native-clips';

/** Same contract as Web `useClipDetail`; reads never generate a summary. */
export function useDeviceClipDetail(clipId: string): ClipDetailPort {
  const [clip, setClip] = useState<ClipDetailData | null>(null);
  const [error, setError] = useState('');
  const [lists, setLists] = useState<NamedList[]>([]);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const setSummary = useCallback((summary: ClipSummary | null) => {
    setClip(value => value?.id === clipId && value.summary !== summary ? { ...value, summary } : value);
  }, [clipId]);
  useEffect(() => {
    const controller = new AbortController(); request.current = controller;
    nativeClips.detail(clipId, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setClip(value); setError(''); } })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [clipId, revision]);
  const loadLists = useCallback(async () => {
    const signal = request.current?.signal ?? new AbortController().signal;
    const next = await nativeSavedLists.all(signal);
    if (!signal.aborted) setLists(next.map(list => ({ ...list, episode_count: list.episodeIDs.length })));
  }, []);
  async function assign(list: NamedList | null) {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    const signal = request.current?.signal;
    try {
      if (list) await nativeClips.move(clipId, list.id, signal); else await nativeClips.removeFromList(clipId, signal);
      if (!signal?.aborted) setClip(value => value ? { ...value, list_id: list?.id ?? null, list_name: list?.name ?? null } : value);
    } finally { pending.current = false; if (!signal?.aborted) setBusy(false); }
  }
  async function createList(draft: ListDraft, signal: AbortSignal) {
    const list = await createDeviceList(draft, signal);
    if (!signal.aborted) setLists(items => [list, ...items]);
    return list;
  }
  async function remove(signal: AbortSignal) { await nativeClips.delete(clipId, signal); }
  return { clip: clip?.id === clipId ? clip : null, error, lists, busy, remove, loadLists, assign, createList, setSummary,
    retry: () => setRevision(value => value + 1) };
}
