import { useCallback, useEffect, useRef, useState } from 'react';
import { activeCloudScope } from '../cloud/cloud-client';
import { isCloudUploadStreamable } from '../cloud/cloud-library-mappers';
import type { CatalogEpisode } from './catalog';
import { episodePresentation } from './catalog';
import { deviceLibraryState, shareDeviceEpisode } from './native-library';
import type { LibraryStateField, LibraryUserState } from './library-user-state';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';

function optimisticNextUserState(current: LibraryUserState, field: LibraryStateField, nextValue: boolean): LibraryUserState {
  const updated: LibraryUserState = { ...current, [field]: nextValue };
  if (field === 'completed' && nextValue) {
    updated.isRead = true;
    updated.inInbox = false;
  }
  if (field === 'inLibrary' && !nextValue) {
    updated.inInbox = false;
  }
  return updated;
}

export function useLibraryEpisodeActions(episode: CatalogEpisode, onChanged: () => void) {
  const { playback, queue } = useMobilePlayback();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const alive = useRef(false);
  const pending = useRef(false);
  const generation = useRef(0);
  const mutationSeq = useRef(0);
  const refreshAfterClose = useRef(false);
  const openRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [local, setLocal] = useState({ source: episode.userState, userState: episode.userState });
  const userState = local.source === episode.userState ? local.userState : episode.userState;
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++; }; }, []);
  const close = useCallback(() => { generation.current++; openRef.current = false; setOpen(false); setError(''); }, []);
  const afterClose = () => {
    if (refreshAfterClose.current) { refreshAfterClose.current = false; onChanged(); }
    else triggerRef.current?.focus({ preventScroll: true });
  };
  async function run(operation: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    const token = generation.current;
    try {
      await operation();
      if (alive.current && token === generation.current) close();
    } catch (cause) {
      if (alive.current && token === generation.current) setError(cause instanceof Error ? cause.message : '操作失败，请重试。');
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const requirePlayable = () => {
    const canStreamCloudUpload = Boolean(activeCloudScope()) && isCloudUploadStreamable(episode);
    if (!episodePresentation(episode).canPlay && !canStreamCloudUpload) throw new Error('本集没有可用音频。');
  };
  const play = () => run(async () => { requirePlayable(); await playback.playChecked(episode.id); });
  const enqueue = (position: 'next' | 'end') => run(async () => { requirePlayable(); await queue.enqueue(position, episode.id); });
  const update = (field: LibraryStateField) => {
    if (field === 'inLibrary') {
      return run(async () => {
        if (!userState) throw new Error('缺少本机节目状态，请刷新后重试。');
        const next = await deviceLibraryState.set(userState, field, false);
        if (!alive.current) return;
        setLocal({ source: episode.userState, userState: next });
        if (openRef.current) refreshAfterClose.current = true;
        else onChanged();
      });
    }
    if (!userState) {
      setError('缺少本机节目状态，请刷新后重试。');
      return Promise.resolve();
    }
    const previousState = userState;
    const targetValue = !userState[field];
    const optimistic = optimisticNextUserState(userState, field, targetValue);
    const seq = ++mutationSeq.current;
    setLocal({ source: episode.userState, userState: optimistic });
    if (openRef.current) close();
    return deviceLibraryState.set(previousState, field, targetValue)
      .then(committed => {
        if (!alive.current || seq !== mutationSeq.current) return;
        setLocal({ source: episode.userState, userState: committed });
        onChanged();
      })
      .catch(cause => {
        if (!alive.current || seq !== mutationSeq.current) return;
        setLocal({ source: episode.userState, userState: previousState });
        setError(cause instanceof Error ? cause.message : '操作失败，请重试。');
      });
  };
  /** Web row share: success closes the menu, a dismissed sheet changes nothing, a failure stays visible. */
  async function share() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    const token = generation.current;
    try {
      await shareDeviceEpisode(episode.id);
      if (alive.current && token === generation.current) close();
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      if (alive.current && token === generation.current) setError(cause instanceof Error ? cause.message : '分享失败');
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return { open, busy, error, triggerRef, userState, close, afterClose, play, enqueue, update, run, share,
    toggle: () => { generation.current++; setError(''); openRef.current = !openRef.current; setOpen(openRef.current); },
    unavailable: (name: string) => setError(`当前阶段尚未接入${name}。`),
  };
}
