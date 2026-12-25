"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { usePlayerControl } from "../../../components/PlayerProvider";
import { createListOverHttp } from "../lists/list-create-api";
import { ClipsLibrarySurface, type ClipsLibraryData } from "./clips-library-surface";
import { useLibraryClips } from "./use-library-clips";

const noop = () => undefined;
const pendingClips: ClipsLibraryData = {
  clips: [],
  lists: [],
  loading: true,
  refreshing: false,
  error: "",
  refresh: async () => undefined,
  loadLists: async () => undefined,
  mutate: async () => undefined,
};
const useLoadingClips = () => pendingClips;

function ClipsLibraryFallback() {
  return <ClipsLibrarySurface useClips={useLoadingClips} startClipReview={noop} createList={createListOverHttp}
    requestedClipID={null} onRequestedClipHandled={noop} />;
}

function ClipsPageBody() {
  return <Suspense fallback={<ClipsLibraryFallback />}><ClipsLibrary /></Suspense>;
}

function ClipsLibrary() {
  const params = useSearchParams();
  const router = useRouter();
  const { startClipReview } = usePlayerControl();
  return <ClipsLibrarySurface useClips={useLibraryClips} startClipReview={startClipReview} createList={createListOverHttp}
    requestedClipID={params.get("clip")} onRequestedClipHandled={() => router.replace("/dashboard/clips", { scroll: false })} />;
}

export default function ClipsPage() {
  return <MemberOnlyPage><ClipsPageBody /></MemberOnlyPage>;
}
