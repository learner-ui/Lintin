import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipsLibraryData } from '../../../../web/app/dashboard/clips/clips-library-surface';
import type { NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { LibraryClip } from '../../../../web/app/dashboard/clips/library-clip-types';
import { createOptimisticSequencer } from '../../../../web/features/optimistic/optimistic-mutation';
import { activeCloudScope } from '../cloud/cloud-client';
import { nativeSavedLists } from '../lists/native-saved-lists';
import { nativeClips } from './native-clips';

let cachedClipsSnapshot: { scope: string; clips: LibraryClip[] } | null = null;

function readClipsSnapshot(scope: string): LibraryClip[] | null {
  return cachedClipsSnapshot && cachedClipsSnapshot.scope === scope ? cachedClipsSnapshot.clips : null;
}

function writeClipsSnapshot(scope: string, clips: LibraryClip[]): void {
  cachedClipsSnapshot = { scope, clips };
}

/** Same contract as Web `useLibraryClips`, over the native Clip repository. */
export function useDeviceClips(client = nativeClips, lists = nativeSavedLists): ClipsLibraryData {
  const isDefaultClient = client === nativeClips;
  const currentScope = activeCloudScope() ?? 'local';
  const initialCached = isDefaultClient ? readClipsSnapshot(currentScope) : null;
  const [clips, setClipsState] = useState<LibraryClip[]>(() => initialCached ?? []);
  const [named, setNamed] = useState<NamedList[]>([]);
  const [loading, setLoading] = useState(() => initialCached === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const readRequest = useRef<AbortController | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const sequencer = useRef(createOptimisticSequencer());
  const committedClipsRef = useRef<LibraryClip[]>(initialCached ?? []);

  const setClips: React.Dispatch<React.SetStateAction<LibraryClip[]>> = useCallback(updater => {
    setClipsState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      if (isDefaultClient) {
        writeClipsSnapshot(activeCloudScope() ?? 'local', next);
      }
      return next;
    });
  }, [isDefaultClient]);

  const refresh = useCallback(() => {
    readRequest.current?.abort();
    const request = new AbortController(); readRequest.current = request;
    return Promise.resolve().then(() => {
      if (request.signal.aborted) return null;
      setRefreshing(true);
      return client.list(request.signal);
    })
      .then(data => {
        if (!request.signal.aborted && data) {
          committedClipsRef.current = data;
          setClips(data);
          setError('');
        }
      })
      .catch((reason: Error) => { if (!request.signal.aborted) setError(reason.message); })
      .finally(() => { if (!request.signal.aborted) { setLoading(false); setRefreshing(false); } });
  }, [client, setClips]);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    const tx = sequencer.current;
    void refresh();
    return () => { controller.abort(); readRequest.current?.abort(); tx.abortAll(); };
  }, [refresh]);

  const loadLists = useCallback(async () => {
    const signal = lifetime.current?.signal ?? new AbortController().signal;
    const result = await lists.all(signal);
    if (!signal.aborted) setNamed(result.map(list => ({ ...list, episode_count: list.episodeIDs.length })));
  }, [lists]);

  const mutate = useCallback(async (clip: LibraryClip, list: NamedList | null | undefined, operationSignal?: AbortSignal) => {
    const tx = sequencer.current.begin();
    const signal = operationSignal && lifetime.current
      ? AbortSignal.any([operationSignal, lifetime.current.signal, tx.signal])
      : operationSignal
        ? AbortSignal.any([operationSignal, tx.signal])
        : lifetime.current
          ? AbortSignal.any([lifetime.current.signal, tx.signal])
          : tx.signal;
    const removing = list === undefined;
    readRequest.current?.abort();
    setRefreshing(false);
    setClips(items => removing
      ? items.filter(item => item.id !== clip.id)
      : items.map(item => item.id === clip.id ? { ...item, list_id: list?.id ?? null, list_name: list?.name ?? null } : item));
    try {
      if (removing) await client.delete(clip.id, signal);
      else if (list) await client.move(clip.id, list.id, signal);
      else await client.removeFromList(clip.id, signal);
      if (signal.aborted) return;
      if (tx.shouldAdvanceCommitted()) {
        committedClipsRef.current = removing
          ? committedClipsRef.current.filter(item => item.id !== clip.id)
          : committedClipsRef.current.map(item => item.id === clip.id ? { ...item, list_id: list?.id ?? null, list_name: list?.name ?? null } : item);
        tx.markCommitted();
      }
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError') && tx.isLatest()) {
        setClips(committedClipsRef.current);
      }
      throw reason;
    } finally {
      tx.finish();
    }
  }, [client, setClips]);

  return { clips, lists: named, loading, refreshing, refresh, error, loadLists, mutate };
}
