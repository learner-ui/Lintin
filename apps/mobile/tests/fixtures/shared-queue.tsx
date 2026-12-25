import '../../src/navigation/web-shell-styles';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { usePlayerOverlays } from '../../../../web/features/player/use-player-overlays';
import { MobileShell } from '../../src/navigation/MobileShell';
import { NativePlayerSurface } from '../../src/player/NativePlayerSurface';
import { NativeQueueDrawer } from '../../src/player/NativeQueueDrawer';
import { useNativePlayer } from '../../src/player/use-native-player';
import { useNativeYouTube } from '../../src/player/use-native-youtube';
import { useNativeQueue } from '../../src/player/use-native-queue';
import { useQueueMetadata } from '../../src/player/use-queue-metadata';
import type { CatalogEpisode } from '../../src/library/catalog';

declare global { interface Window { queueFixtureEpisodes: CatalogEpisode[] } }
const text = (zh: string) => zh;
function Fixture() {
  const navigate = useNavigate(); const route = useLocation();
  const playback = useNativePlayer(); const queue = useNativeQueue(); const overlays = usePlayerOverlays();
  const youtube = useNativeYouTube(playback);
  const metadata = useQueueMetadata(queue.state);
  const { closeSurfacesForNavigation, closeDrawer } = overlays;
  useEffect(() => closeSurfacesForNavigation(), [route.key, closeSurfacesForNavigation]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeDrawer(); };
    window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape);
  }, [closeDrawer]);
  const episode = window.queueFixtureEpisodes.find(item => item.id === playback.state.episodeID);
  return <><MobileShell pathname={route.pathname} navigate={navigate} back={() => navigate(-1)} openHotkeys={overlays.openHotkeys}>
    <div style={{ height: 1400 }} data-testid="route" data-metadata-ids={metadata.episodes.map(episode => episode.id).join(',')}
      data-metadata-titles={metadata.episodes.map(episode => episode.title).join('|')}>{route.pathname}
      {metadata.error && <p role="alert">{metadata.error}<button onClick={metadata.retry}>重试队列元数据</button></p>}
    </div>
  </MobileShell>
    {episode && <NativePlayerSurface episode={episode} playback={playback} youtube={youtube} {...overlays} settingsOpen={false} text={text}
      onCollapse={overlays.collapseExpandedPlayer} onExpand={overlays.openExpandedPlayer}
      onOpenSettings={overlays.openSettings} onOpenQueue={overlays.openQueueDrawer}
      onOpenTranscript={() => { void navigate(`/dashboard/episodes/${episode.id}?tab=transcript`); }} />}
    {overlays.drawer === 'queue' && <NativeQueueDrawer queue={queue} playback={playback} episodes={metadata.episodes}
      metadataError={metadata.error}
      state={overlays.queuePresence === 'open' ? 'open' : 'closed'} onClose={overlays.closeDrawer} text={text} />}
  </>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider>);
