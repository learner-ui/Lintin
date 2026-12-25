"use client";
import { useLibraryShare } from "../../../../features/library/use-library-share";
import type { ShareClip } from "./clip-share-card";
import { ClipShareDialogSurface } from "./clip-share-dialog-surface";
import { useClipShareImage } from "./use-clip-share-image";

const useClipShareLink = (id: string) => useLibraryShare("clips", id);

export function ClipShareDialog({ clip, onClose }: { clip: ShareClip & { id: string }; onClose: () => void }) {
  return <ClipShareDialogSurface clip={clip} onClose={onClose} useShareLink={useClipShareLink} useShareImage={useClipShareImage} />;
}
