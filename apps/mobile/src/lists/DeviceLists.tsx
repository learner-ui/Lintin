import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ListsContent, type EpisodeList, type ListsPort } from '../../../../web/app/dashboard/lists/lists-content';
import { ActionNotice } from '../../../../web/components/ActionNotice';
import { parseListKind } from '../../../../web/lib/list-kind';
import { listDeviceEpisodes } from '../library/native-library';
import { nativeSavedLists, shareDeviceList } from './native-saved-lists';
import type { DeviceSavedList } from './saved-lists-client';

function project(list: DeviceSavedList): EpisodeList {
  return { ...list, episode_count: list.episodeIDs.length, podcast_count: list.podcastIDs.length, clip_count: list.clipIDs.length, episodes: [] };
}
export function DeviceLists({ client = nativeSavedLists, episodes = listDeviceEpisodes, share = shareDeviceList }: {
  client?: typeof nativeSavedLists; episodes?: typeof listDeviceEpisodes; share?: typeof shareDeviceList;
}) {
  const [search, setSearch] = useSearchParams();
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const port = useMemo<ListsPort>(() => ({
    all: async signal => {
      const [lists, items] = await Promise.all([client.all(signal), episodes(signal)]);
      signal.throwIfAborted();
      const byID = new Map(items.map(item => [item.id, item]));
      return Promise.all(lists.map(async list => ({ ...project(list),
        preview_images_by_kind: { podcasts: list.podcastIDs.length
          ? (await client.podcasts(list.id, signal)).flatMap(item => item.image_url ? [item.image_url] : []).slice(0, 4) : [] },
        episodes: list.episodeIDs.flatMap(id => {
        const item = byID.get(id);
        return item ? [{ id, title: item.title, episode_image_url: item.artworkUrl, podcast_image_url: item.podcastArtworkUrl }] : [];
      }) })));
    },
    save: async (editing, draft, signal) => {
      const saved = editing ? await client.update(editing.id, draft, signal) : await client.create(draft, signal);
      return { ...project(saved), episodes: editing?.episodes ?? [], preview_images_by_kind: editing?.preview_images_by_kind };
    },
    remove: (id, signal) => client.delete(id, signal),
  }), [client, episodes]);
  return <>
    <ListsContent port={port} view={parseListKind(search.get('kind')) || 'episodes'}
      selectView={kind => setSearch(previous => { const next = new URLSearchParams(previous); next.set('kind', kind); return next; }, { replace: true })}
      renderShare={(id, close) => <SystemListShare key={id} id={id} share={share} close={close}
        onError={message => setNotice(value => ({ message, sequence: value.sequence + 1 }))} />} />
    <ActionNotice message={notice.message} sequence={notice.sequence} />
  </>;
}

export function SystemListShare({ id, share, close, onError }: { id: number; share: typeof shareDeviceList; close: () => void; onError: (message: string) => void }) {
  const started = useRef(false);
  const callbacks = useRef({ close, onError });
  useEffect(() => { callbacks.current = { close, onError }; }, [close, onError]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void share(id).catch(error => callbacks.current.onError(error instanceof Error ? error.message : '系统分享未完成。'))
      .finally(() => callbacks.current.close());
  }, [id, share]);
  return null;
}
