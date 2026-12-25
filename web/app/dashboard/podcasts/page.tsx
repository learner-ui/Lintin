"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { useDiscoveryQuery } from "../../../features/discovery/use-discovery-resource";
import { LibraryPodcastRow, type LibraryPodcast } from "./library-podcast-row";
import { PodcastsLibrarySurface } from "./podcasts-library-surface";

function useLibraryPodcasts() {
  return useDiscoveryQuery<LibraryPodcast[]>("/api/podcasts");
}

function PodcastsPageBody() {
  return <PodcastsLibrarySurface usePodcasts={useLibraryPodcasts} Row={LibraryPodcastRow} />;
}

export default function PodcastsPage() {
  return <MemberOnlyPage><PodcastsPageBody /></MemberOnlyPage>;
}
