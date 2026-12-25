"use client";

import { useRouter } from "next/navigation";
import { usePlayerControl } from "../../../../components/PlayerProvider";
import { ClipDetailSurface } from "./clip-detail-surface";
import { ClipShareDialog } from "./clip-share-dialog";
import { useClipDetail } from "./use-clip-detail";
import { useClipSummary } from "./use-clip-summary";

const webAudioExport = (clipId: string) => ({ href: `/api/clips/${clipId}/audio` });

export function ClipDetail({ clipId }: { clipId: string }) {
  const router = useRouter();
  const { startClipReview } = usePlayerControl();
  return <ClipDetailSurface clipId={clipId} useDetail={useClipDetail} useSummary={useClipSummary} startClipReview={startClipReview}
    onDeleted={() => router.replace("/dashboard/clips")} audioExport={webAudioExport}
    renderShare={(clip, onClose) => <ClipShareDialog clip={clip} onClose={onClose} />} />;
}
