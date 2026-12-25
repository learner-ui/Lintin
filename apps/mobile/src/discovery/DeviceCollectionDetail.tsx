import './collections-styles';
import { useMemo } from 'react';
import { EditorialCollectionDetailSurface, type EditorialCollectionPort } from '../../../../web/app/dashboard/collections/[id]/collection-detail-surface';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { nativeDiscovery } from './native-discovery';
import { useDeviceCollection } from './use-device-discovery';

/** Collection detail on native playback and queue; sharing carries the collection text (no public device URL). */
export function DeviceCollectionDetail({ collectionId }: { collectionId: string }) {
  const { playback, queue } = useMobilePlayback();
  const port = useMemo<EditorialCollectionPort>(() => ({
    play: episode => { void playback.play(episode.id); },
    async enqueueAll(episodes) {
      for (const episode of episodes) await queue.enqueue('end', episode.id);
    },
    async share(collection) {
      await nativeDiscovery.shareCollection(collection.id);
      return 'shared';
    },
  }), [playback, queue]);
  return <EditorialCollectionDetailSurface collectionId={collectionId} useCollection={useDeviceCollection} port={port} />;
}
