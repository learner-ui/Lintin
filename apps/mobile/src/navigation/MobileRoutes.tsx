import { Link, Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router';
import { DeviceLibrary } from '../library/DeviceLibrary';
import { DeviceSettings } from '../settings/DeviceSettings';
import { DeviceBilling } from '../settings/DeviceBilling';
import { DeviceEpisodeWorkspace } from '../episodes/DeviceEpisodeWorkspace';
import { DeviceAudioUpload } from '../imports/DeviceAudioUpload';
import { DeviceFeedImport } from '../imports/DeviceFeedImport';
import { DeviceAddContent } from '../imports/DeviceAddContent';
import { DeviceAskHistory } from '../ask/DeviceAskHistory';
import { DeviceAskPage } from '../ask/DeviceAskPage';
import { DeviceLists } from '../lists/DeviceLists';
import { DeviceListDetail } from '../lists/DeviceListDetail';
import { DevicePodcastDetail } from '../podcasts/DevicePodcastDetail';
import { DevicePodcasts } from '../podcasts/DevicePodcasts';
import { DeviceClips } from '../clips/DeviceClips';
import { DeviceClipDetail } from '../clips/DeviceClipDetail';
import { DeviceHome } from '../discovery/DeviceHome';
import { DeviceDiscoveryPage } from '../discovery/DeviceDiscoveryPage';
import { DeviceCollections } from '../discovery/DeviceCollections';
import { DeviceCollectionDetail } from '../discovery/DeviceCollectionDetail';
import { DeviceSearch } from '../search/DeviceSearch';
import { DeviceCatalogOpen } from '../search/DeviceCatalogOpen';
import { DeviceJobs } from '../admin/DeviceJobs';
import { DevicePublicCorpus } from '../admin/DevicePublicCorpus';
import { parseListKind } from '../../../../web/lib/list-kind';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { useCloudMode } from '../cloud/CloudModeProvider';
import { CloudLogin } from '../cloud/CloudLogin';

function ListDetailRoute() {
  const { id } = useParams();
  const [search] = useSearchParams();
  if (!id || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return <UnavailableRoute />;
  return <DeviceListDetail key={id} id={Number(id)} kind={parseListKind(search.get('kind'))} />;
}
function ClipDetailRoute() {
  const { id } = useParams();
  if (!id || !/^[0-9a-f]{32}$/.test(id)) return <UnavailableRoute />;
  return <DeviceClipDetail key={id} clipId={id} />;
}

function CollectionDetailRoute() {
  const { id } = useParams();
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) return <UnavailableRoute />;
  return <DeviceCollectionDetail key={id} collectionId={id} />;
}

function PodcastDetailRoute() {
  const { id } = useParams();
  if (!id || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return <UnavailableRoute />;
  return <DevicePodcastDetail key={id} podcastId={Number(id)} />;
}

function AskRoute({ mode }: { mode: 'welcome' | 'query' | 'saved' }) {
  const { id } = useParams();
  const [search] = useSearchParams();
  const location = useLocation();
  const { playback } = useMobilePlayback();
  return <DeviceAskPage key={location.pathname + location.search} mode={mode} id={id}
    question={search.get(mode === 'welcome' ? 'question' : 'q') ?? ''} play={playback.play} />;
}

function UnavailableRoute() {
  return <section className="mobile-pilot-route" role="alert"><p>页面不存在或已迁移至云端工作台。</p><Link to="/dashboard/home">返回首页</Link></section>;
}

function EpisodeRoute({ legacy = false }: { legacy?: boolean }) {
  const { episodeID: raw } = useParams();
  const id = Number(raw);
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) return <UnavailableRoute />;
  if (legacy) return <Navigate to={`/dashboard/episodes/${id}?tab=transcript`} replace />;
  return <DeviceEpisodeWorkspace key={id} episodeID={id} />;
}

/** HashRouter keeps bundled WKWebView resources independent of server path fallbacks.
 * https://api.reactrouter.com/v8/functions/react-router.HashRouter.html
 */
export function MobileRoutes() {
  const { state } = useCloudMode();
  if (!state.authenticated) {
    return (
      <Routes>
        <Route path="/login" element={<CloudLogin />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  return <Routes>
    <Route path="/login" element={<Navigate to="/dashboard/home" replace />} />
    <Route path="/" element={<Navigate to="/dashboard/home" replace />} />
    <Route path="/dashboard/home" element={<DeviceHome />} />
    <Route path="/dashboard/trending/episodes" element={<DeviceDiscoveryPage kind="episodes" />} />
    <Route path="/dashboard/trending/podcasts" element={<DeviceDiscoveryPage kind="podcasts" />} />
    <Route path="/dashboard/trending/latest" element={<DeviceDiscoveryPage kind="latest" />} />
    <Route path="/dashboard/collections" element={<DeviceCollections />} />
    <Route path="/dashboard/collections/:id" element={<CollectionDetailRoute />} />
    <Route path="/dashboard/search" element={<DeviceSearch />} />
    <Route path="/dashboard/catalog/open" element={<DeviceCatalogOpen />} />
    <Route path="/dashboard/episodes" element={<DeviceLibrary />} />
    <Route path="/dashboard/lists" element={<DeviceLists />} />
    <Route path="/dashboard/lists/:id" element={<ListDetailRoute />} />
    <Route path="/dashboard/podcasts" element={<DevicePodcasts />} />
    <Route path="/dashboard/clips" element={<DeviceClips />} />
    <Route path="/dashboard/clips/:id" element={<ClipDetailRoute />} />
    <Route path="/dashboard/podcasts/:id" element={<PodcastDetailRoute />} />
    <Route path="/dashboard/new" element={<DeviceAddContent />} />
    <Route path="/dashboard/ask/history" element={<DeviceAskHistory />} />
    <Route path="/dashboard/ask" element={<AskRoute mode="welcome" />} />
    <Route path="/dashboard/ask/q" element={<AskRoute mode="query" />} />
    <Route path="/dashboard/answer/:id" element={<AskRoute mode="saved" />} />
    <Route path="/dashboard/import" element={<DeviceFeedImport />} />
    <Route path="/dashboard/episodes/upload" element={<DeviceAudioUpload />} />
    <Route path="/dashboard/upload" element={<Navigate to="/dashboard/episodes/upload" replace />} />
    <Route path="/dashboard/settings" element={<DeviceSettings />} />
    <Route path="/dashboard/billing" element={<DeviceBilling />} />
    <Route path="/dashboard/public-corpus" element={<DevicePublicCorpus />} />
    <Route path="/dashboard/jobs" element={<DeviceJobs />} />
    <Route path="/dashboard/episodes/:episodeID" element={<EpisodeRoute />} />
    <Route path="/settings/providers" element={<Navigate to="/dashboard/settings" replace />} />
    <Route path="/episodes/:episodeID/transcript" element={<EpisodeRoute legacy />} />
    <Route path="*" element={<UnavailableRoute />} />
  </Routes>;
}
