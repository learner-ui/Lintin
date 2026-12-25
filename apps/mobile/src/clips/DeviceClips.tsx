import { useNavigate, useSearchParams } from 'react-router';
import { ClipsLibrarySurface } from '../../../../web/app/dashboard/clips/clips-library-surface';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { createDeviceList } from './clip-lists';
import { useDeviceClips } from './use-device-clips';

const useClips = () => useDeviceClips();

/** Library / Clips: the shared Web page over native Clips and native Clip Review. */
export function DeviceClips() {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const { clipReview } = useMobilePlayback();
  return <ClipsLibrarySurface useClips={useClips} startClipReview={clipReview.start} createList={createDeviceList}
    requestedClipID={search.get('clip')} onRequestedClipHandled={() => { void navigate('/dashboard/clips', { replace: true }); }} />;
}
