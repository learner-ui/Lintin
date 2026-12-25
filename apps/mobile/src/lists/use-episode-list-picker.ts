import { useCallback, useEffect, useRef, useState } from 'react';
import type { NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { ListDraft } from '../../../../web/app/dashboard/lists/list-editor';
import { nativeSavedLists } from './native-saved-lists';
import type { DeviceSavedList } from './saved-lists-client';

const named = (list: DeviceSavedList): NamedList => ({ ...list, episode_count: list.episodeIDs.length });
export function useEpisodeListPicker(episodeID: number, onChanged: () => void, client = nativeSavedLists) {
  const [lists, setLists] = useState<DeviceSavedList[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [currentListName, setCurrentListName] = useState<string | undefined>();
  const request = useRef<AbortController | null>(null);
  const revision = useRef(0);
  useEffect(() => () => request.current?.abort(), [episodeID]);
  async function refresh() {
    revision.current++;
    request.current?.abort();
    const current = new AbortController(); request.current = current;
    const result = await client.all(current.signal);
    current.signal.throwIfAborted(); setLists(result);
    setCurrentListName(result.find(item => item.episodeIDs.includes(episodeID))?.name);
  }
  const readMembership = useCallback(async (signal: AbortSignal) => {
    const version = revision.current;
    const result = await client.all(signal);
    signal.throwIfAborted();
    if (version === revision.current) setCurrentListName(result.find(item => item.episodeIDs.includes(episodeID))?.name);
  }, [client, episodeID]);
  function close() { request.current?.abort(); setLists(null); setBusy(false); }
  async function assign(list: NamedList | null) {
    if (busy) return;
    revision.current++;
    const current = new AbortController(); request.current?.abort(); request.current = current;
    const previousListName = currentListName;
    setBusy(true);
    setCurrentListName(list?.name);
    setLists(null);
    try {
      if (list) await client.moveEpisode(episodeID, list.id, current.signal);
      else {
        const existing = lists?.find(item => item.episodeIDs.includes(episodeID));
        if (existing) await client.removeEpisode(episodeID, existing.id, current.signal);
      }
      current.signal.throwIfAborted();
      onChanged();
    } catch (error) {
      if (!current.signal.aborted) setCurrentListName(previousListName);
      throw error;
    } finally { if (!current.signal.aborted) setBusy(false); }
  }
  async function create(draft: ListDraft, signal: AbortSignal) {
    const created = await client.create(draft, signal);
    signal.throwIfAborted(); setLists(items => items ? [...items, created] : items);
    return named(created);
  }
  return { open: lists !== null, lists: lists?.map(named) ?? [], busy, refresh, close, assign, create,
    currentListName, readMembership };
}
