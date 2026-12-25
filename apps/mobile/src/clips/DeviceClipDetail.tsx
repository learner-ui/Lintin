import type { RefObject } from 'react';
import { useNavigate } from 'react-router';
import { ClipDetailSurface } from '../../../../web/app/dashboard/clips/[id]/clip-detail-surface';
import { ClipShareDialogSurface, type ClipShareLink } from '../../../../web/app/dashboard/clips/[id]/clip-share-dialog-surface';
import { useClipShareImage } from '../../../../web/app/dashboard/clips/[id]/use-clip-share-image';
import { useMobilePlayback } from '../player/MobilePlaybackProvider';
import { shareClipAudio, shareClipImage } from './native-clips';
import { useDeviceClipDetail } from './use-device-clip-detail';
import { useDeviceClipSummary } from './use-device-clip-summary';

// A device-local file is not a public URL (plan §16.5): the link tab stays unavailable, never fake.
const noPublicLink: ClipShareLink = { share: null, busy: false, error: '', toggle: async () => {}, retry: () => {} };
const useNoPublicLink = () => noPublicLink;
const useDeviceShareImage = (card: RefObject<HTMLDivElement | null>) => useClipShareImage(card, shareClipImage);
const useSummary = (clipId: string) => useDeviceClipSummary(clipId);
const deviceAudioExport = (clipId: string) => ({ run: () => shareClipAudio(clipId) });

/** Shared Web Clip detail over native data, native Clip Review and native file sharing. */
export function DeviceClipDetail({ clipId }: { clipId: string }) {
  const navigate = useNavigate();
  const { clipReview } = useMobilePlayback();
  return <ClipDetailSurface clipId={clipId} useDetail={useDeviceClipDetail} useSummary={useSummary} startClipReview={clipReview.start}
    onDeleted={() => { void navigate('/dashboard/clips', { replace: true }); }} audioExport={deviceAudioExport}
    renderShare={(clip, onClose) => <ClipShareDialogSurface clip={clip} onClose={onClose} useShareLink={useNoPublicLink} useShareImage={useDeviceShareImage} />} />;
}
