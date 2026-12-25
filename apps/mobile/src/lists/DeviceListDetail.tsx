import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { CollectionDetailSurface } from '../../../../web/app/dashboard/lists/[id]/collection-detail-surface';
import type { ListKind } from '../../../../web/app/dashboard/lists/list-editor';
import { ActionNotice } from '../../../../web/components/ActionNotice';
import { nativeSavedLists, shareDeviceList, shareListPodcast } from './native-saved-lists';
import { LibraryPodcastRowSurface } from '../../../../web/app/dashboard/podcasts/library-podcast-row-surface';
import { createListPodcastPort } from './list-podcast-port';
import { listDeviceEpisodes, readDeviceEpisode } from '../library/native-library';
import { MobileLibraryEpisode } from '../library/MobileLibraryEpisode';
import { SystemListShare } from './DeviceLists';
import { createListDetailPort } from './list-detail-port';
import './list-detail-styles';
import { ListClipMembersSurface, type ListClipPort } from '../../../../web/app/dashboard/lists/[id]/list-clip-members-surface';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { nativeClips } from '../clips/native-clips';
import { createDeviceList } from '../clips/clip-lists';
import type { LibraryClip } from '../../../../web/app/dashboard/clips/library-clip-types';

const clipItem = (clip: LibraryClip) => ({ id: clip.id, episodeId: clip.episode_id, title: clip.title, episodeTitle: clip.episode_title,
  podcastTitle: clip.podcast_title, imageUrl: clip.episode_image_url || clip.podcast_image_url, durationSeconds: clip.end_seconds - clip.start_seconds });
const podcastPort = createListPodcastPort(nativeSavedLists, shareListPodcast);

export function DeviceListDetail({ id, kind }: { id: number; kind?: ListKind }) {
  const navigate = useNavigate();
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const { clipReview, queue } = useMobilePlayback();
  const startReview = clipReview.start;
  const enqueueRef = useRef(queue.enqueue);
  useLayoutEffect(() => { enqueueRef.current = queue.enqueue; });
  const memberRequest = useRef<AbortController | null>(null);
  const lifetimeRef = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetimeRef.current = controller;
    return () => {
      memberRequest.current?.abort();
      controller.abort();
    };
  }, [id]);
  const clipPort = useMemo<ListClipPort>(() => ({
    lists: async signal => (await nativeSavedLists.all(signal ?? lifetimeRef.current.signal)).map(list => ({ ...list, episode_count: list.episodeIDs.length })),
    change: async (clip, list, signal) => {
      const effectiveSignal = signal ?? lifetimeRef.current.signal;
      if (list === undefined) await nativeClips.delete(clip.id, effectiveSignal);
      else if (list) await nativeClips.move(clip.id, list.id, effectiveSignal);
      else await nativeClips.removeFromList(clip.id, effectiveSignal);
    },
    createList: createDeviceList,
    startClipReview: startReview,
  }), [startReview]);
  const { port, catalog, removeMember } = useMemo(() => {
    return createListDetailPort(id, {
      lists: nativeSavedLists, episode: readDeviceEpisode, episodes: listDeviceEpisodes,
      enqueue: episodeID => enqueueRef.current('end', episodeID),
      deleted: () => navigate('/dashboard/lists'),
      clips: signal => nativeClips.listForList(id, signal), review: clips => startReview(clips.map(clipItem)),
    });
  }, [id, navigate, startReview]);
  return <>
    <CollectionDetailSurface requestedKind={kind} port={port} surfaces={{
      episode: (episode, _collection, refresh) => {
        const record = catalog.get(episode.id);
        return record ? <MobileLibraryEpisode key={episode.id} episode={record} onChanged={refresh} onRemoveFromList={async () => {
          const request = new AbortController(); memberRequest.current = request;
          try { await removeMember(episode.id, request.signal); request.signal.throwIfAborted(); refresh(); }
          finally { if (memberRequest.current === request) memberRequest.current = null; }
        }} /> : null;
      },
      podcast: (podcast, _collection, changed) => <LibraryPodcastRowSurface key={podcast.id} podcast={podcast} port={podcastPort} onPodcastChange={changed} />,
      clips: (clips, remove) => <ListClipMembersSurface clips={clips} onRemove={remove} port={clipPort} />,
      share: close => <SystemListShare id={id} share={shareDeviceList} close={close} onError={message => setNotice(value => ({ message, sequence: value.sequence + 1 }))} />,
    }} />
    <ActionNotice message={notice.message} sequence={notice.sequence} />
  </>;
}
