import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { NativePlayerSettings } from '../../src/player/NativePlayerSettings';
import { usePlayerOverlays } from '../../../../web/features/player/use-player-overlays';
import { MobileShell } from '../../src/navigation/MobileShell';
import { NativePlayerSurface } from '../../src/player/NativePlayerSurface';
import { useNativePlayer } from '../../src/player/use-native-player';
import { useNativeYouTube } from '../../src/player/use-native-youtube';
import '../../src/navigation/web-shell-styles';

const text = (zh: string) => zh;
function Fixture() {
  const navigate = useNavigate();
  const route = useLocation();
  const playback = useNativePlayer();
  const youtube = useNativeYouTube(playback);
  const overlays = usePlayerOverlays();
  const [queueRequests, setQueueRequests] = useState(0);
  const { state } = playback;
  const episode = { id: 6420, title: '月饼市场持续降温，豆包缩减对话业务团队', podcastTitle: '声动早咖啡',
    artworkUrl: 'https://fdfs.xmcdn.com/storages/0983-audiofreehighqps/D4/1A/GMCoOScJrkz2AAeCmQKsjYjP.jpeg',
    positionSeconds: 3.49, remoteAudioUrl: null, hasLocalAudio: true, durationSeconds: 713 };
  return <><MobileShell pathname={route.pathname} navigate={navigate} back={() => navigate(-1)} openHotkeys={overlays.openHotkeys}>
    <div style={{ height: 1400 }} data-testid="fixture-route">{route.pathname}{route.search}
      <output data-testid="queue-requests">{queueRequests}</output>
      {playback.error || state.error ? <p role="alert">{playback.error || state.error}</p> : null}
    </div>
  </MobileShell>
    <NativePlayerSurface episode={episode} playback={playback} youtube={youtube} {...overlays} settingsOpen={overlays.settingsPresence === 'open'} text={text}
      onCollapse={overlays.collapseExpandedPlayer} onExpand={overlays.openExpandedPlayer}
      onOpenSettings={overlays.openSettings} onOpenQueue={() => setQueueRequests(n => n + 1)}
      onOpenTranscript={() => { void navigate(`/dashboard/episodes/${episode.id}?tab=transcript&t=${Math.floor(state.position)}`); }} />
    <NativePlayerSettings playback={playback} presence={overlays.settingsPresence} text={text} onClose={overlays.closeSettings} />
  </>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider></StrictMode>);
